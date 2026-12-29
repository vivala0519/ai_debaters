import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { callProvider, extractProviderText } = loadModule("src/lib/server/providers.ts");
const { claudeOutput } = loadModule("src/lib/server/claude-output.ts");
const { testProviderConnection } = loadModule("src/lib/server/connection-test.ts");
const { MODEL_OPTIONS } = loadModule("src/lib/model-options.ts");
const { runDebate } = loadModule("src/lib/server/debate-engine.ts");
const { parseHistoryDebate } = loadModule("src/lib/history.ts");
const { debateMarkdown } = loadModule("src/lib/client-store.ts");
const config = {
  providerId: "claude", model: "claude-fable-5-2", apiKey: "test", claudeEffort: "xhigh",
  prompt: "입론을 작성하세요.", system: "발언 지침", signal: new AbortController().signal,
};
const json = (text, stop_reason = "end_turn") => Response.json({
  stop_reason, content: [{ type: "thinking", thinking: "DO_NOT_FORWARD" }, { type: "text", text }],
});
function stream(text, stop_reason) {
  const frames = [
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "DO_NOT_FORWARD" } },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } },
    ...(stop_reason ? [{ type: "message_delta", delta: { stop_reason } }, { type: "message_stop" }] : []),
  ];
  return new Response(frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join(""),
    { headers: { "Content-Type": "text/event-stream" } });
}

test("each selectable Claude debate model streams at its combined output cap, independent of effort", () => {
  for (const { id } of MODEL_OPTIONS.claude) {
    for (const level of [undefined, "low", "medium", "high", "xhigh", "max"]) {
      const body = claudeOutput(id, level, "debate");
      assert.equal(body.max_tokens, 128000);
      assert.equal(body.stream, true);
      if (level) assert.equal(body.output_config.effort, level);
    }
    assert.deepEqual(claudeOutput(id, "low", "search"), { max_tokens: 4096, output_config: { effort: "low" } });
  }
  for (const [model, limit] of [["claude-opus-4-20250514", 32000], ["claude-haiku-4-5-20251001", 64000],
    ["claude-sonnet-4-6", 128000], ["unrecognized", 4096]]) {
    assert.equal(claudeOutput(model, undefined, "debate").max_tokens, limit);
  }
});

test("Claude continues only the interrupted answer, retaining the original image, topic, effort and whitespace", async t => {
  const calls = [], progress = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return calls.length === 1 ? stream("사진의 근거는 ", "max_tokens") : stream("두 가지입니다.", "end_turn");
  });
  const answer = await callProvider({
    ...config, photo: "data:image/jpeg;base64,/9j/2Q==", onClaudeRetry: text => progress.push(text),
  });
  assert.equal(answer, "사진의 근거는 두 가지입니다.");
  assert.deepEqual(progress, ["사진의 근거는"]);
  assert.equal(calls.length, 2);
  const [initial, followup] = calls;
  assert.deepEqual(followup.messages[0], initial.messages[0]);
  assert.equal(followup.messages[0].content[0].type, "image");
  assert.deepEqual(followup.messages[1], { role: "assistant", content: "사진의 근거는 " });
  assert.equal(followup.messages[2].role, "user");
  assert.equal(followup.output_config.effort, "xhigh");
  assert.equal(followup.stream, true);
  assert.ok(!JSON.stringify(calls).includes("DO_NOT_FORWARD"));
});

test("a thinking-only max_tokens retries once with a shorter instruction, Low effort and no empty assistant turn", async t => {
  const calls = [], progress = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return calls.length === 1 ? json("", "max_tokens") : json("짧은 입론");
  });
  assert.equal(await callProvider({ ...config, onClaudeRetry: text => progress.push(text) }), "짧은 입론");
  assert.deepEqual(progress, [""]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].output_config.effort, "low");
  assert.deepEqual(calls[1].messages, calls[0].messages);
  assert.notEqual(calls[1].system, calls[0].system);
});

test("partial answers survive a second limit, failed continuation or dropped stream, without a third request", async t => {
  const start = "첫 주장";
  const cases = [
    [json("과 근거", "max_tokens"), "첫 주장과 근거"],
    [new Response("DO_NOT_FORWARD", { status: 429 }), start],
    [stream("과 근거"), "첫 주장과 근거"],
    [json(""), start],
    [json(start), start],
  ];
  let second, count;
  t.mock.method(globalThis, "fetch", async () => ++count === 1 ? json(start, "max_tokens") : second);
  for (const [response, expected] of cases) {
    count = 0;
    second = response;
    await assert.rejects(callProvider(config), error => {
      assert.equal(error.partialText, expected);
      assert.doesNotMatch(error.message, /DO_NOT_FORWARD/);
      return true;
    });
    assert.equal(count, 2);
  }
  count = 0;
  second = json(start + "과 추가 근거");
  assert.equal(await callProvider(config), "첫 주장과 추가 근거");
  assert.equal(extractProviderText("claude", { stop_reason: "max_tokens", content: [{ type: "text", text: start }] }), start);
});

test("no automatic follow-up for a connection test, cancellation, HTTP error, context limit or interruption", async t => {
  const calls = [];
  let response;
  t.mock.method(globalThis, "fetch", async (_url, init) => { calls.push(JSON.parse(init.body)); return response; });
  response = json("", "max_tokens");
  await assert.rejects(testProviderConnection(config, config.signal));
  assert.equal(calls[0].stream, undefined);
  assert.equal(calls[0].max_tokens, 32768);
  const controller = new AbortController();
  response = json("일부", "max_tokens");
  await assert.rejects(callProvider({ ...config, signal: controller.signal, onClaudeRetry: () => controller.abort() }),
    error => error === controller.signal.reason);
  response = new Response("error", { status: 401 });
  await assert.rejects(callProvider(config), { status: 401 });
  response = json("일부", "model_context_window_exceeded");
  await assert.rejects(callProvider(config), { partialText: "일부" });
  response = stream("끊긴 답변");
  await assert.rejects(callProvider(config), { partialText: "끊긴 답변" });
  assert.equal(calls.length, 5);
});

test("debate events replace the provisional answer once, carry only visible partial text forward and preserve it in history", async t => {
  const calls = [], events = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("anthropic.com")) {
      calls.push(JSON.parse(init.body));
      if (calls.length === 1) return json("초안", "max_tokens");
      if (calls.length === 2) return json(" 미완성", "max_tokens");
      return json("후속 발언");
    }
    return Response.json(url.includes("openai.com")
      ? { output: [{ type: "message", content: [{ type: "output_text", text: "GPT 입론" }] }] }
      : { candidates: [{ content: { parts: [{ text: "Gemini 입론" }] } }] });
  });
  const details = { topic: "주제", position: "", mode: "live" };
  await runDebate({ ...details, credentials: { gpt: "a", claude: "b", gemini: "c" } }, event => events.push(event), config.signal);
  const [progress] = events.filter(event => event.type === "message-retry");
  const messages = events.filter(event => event.type === "message").map(event => event.message);
  const final = messages.find(message => message.id === progress.message.id);
  assert.equal(progress.message.content, "초안");
  assert.equal(final.status, "error");
  assert.equal(final.content, "초안 미완성");
  assert.match(calls[2].messages[0].content, /초안 미완성/);
  assert.match(calls[2].messages[0].content, /"status":"partial"/);
  assert.doesNotMatch(JSON.stringify([events, calls]), /DO_NOT_FORWARD/);
  assert.equal(calls.length, 4);
  assert.equal(messages.length, 9);
  assert.equal(events.at(-1).hasErrors, true);
  const saved = parseHistoryDebate({ ...details, id: "demo", createdAt: new Date().toISOString(), messages, status: "error" });
  assert.match(debateMarkdown(saved), /미완성 답변[\s\S]*초안 미완성/);
});
