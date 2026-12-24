import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { PROVIDERS } = loadModule("src/lib/debate.ts");
const { MODEL_OPTIONS } = loadModule("src/lib/model-options.ts");
const { prepareDebateStart } = loadModule("src/lib/debate-start.ts");
const { readSettings } = loadModule("src/lib/client-store.ts");
const { describeClaudeEffort } = loadModule("src/lib/claude-effort.ts");
const { validateDebateRequest } = loadModule("src/lib/server/input.ts");
const { validateConnectionTestRequest, testProviderConnection } = loadModule("src/lib/server/connection-test.ts");
const { runDebate } = loadModule("src/lib/server/debate-engine.ts");
const model = "claude-fable-5-2";
const connection = { providerId: "claude", model, apiKey: "test" };
const config = { providers: PROVIDERS, apiKeys: { enabled: false }, availableProviders: [] };
const settings = {
  credentials: { gpt: "test", claude: "test", gemini: "test" },
  models: { gpt: "gpt-5.4-mini", claude: model, gemini: "gemini-3.8-flash" },
};

test("all five Claude levels survive review and request validation, with no effect on demo mode", () => {
  for (const { id } of MODEL_OPTIONS.claude) {
    for (const claudeEffort of ["low", "medium", "high", "xhigh", "max"]) {
      const selected = { ...settings, models: { ...settings.models, claude: id }, claudeEffort };
      const review = prepareDebateStart("질문", "", "live", selected, config);
      selected.claudeEffort = "low";
      assert.equal(validateDebateRequest(review.request).claudeEffort, claudeEffort);
      for (const participant of review.participants) {
        assert.equal(participant.claudeEffort, participant.id === "claude" ? claudeEffort : undefined);
      }
    }
  }
  const demo = prepareDebateStart("질문", "", "demo", { ...settings, claudeEffort: "max" }, config);
  assert.equal(demo.request.claudeEffort, undefined);
});

test("invalid effort is rejected before testing or starting a debate", () => {
  for (const claudeEffort of [null, 1, "", "HIGH", "extra", ["max"], { effort: "max" }]) {
    assert.throws(() => validateDebateRequest({ topic: "질문", mode: "live", models: settings.models, claudeEffort }), { status: 400 });
    assert.throws(() => validateConnectionTestRequest({ ...connection, claudeEffort }), { status: 400 });
  }
  assert.throws(() => validateConnectionTestRequest({ ...connection, providerId: "gpt", claudeEffort: "high" }), { status: 400 });
  assert.throws(() => validateConnectionTestRequest({ ...connection, model: "claude-sonnet-4-6", claudeEffort: "xhigh" }), { status: 400 });
  assert.throws(() => validateConnectionTestRequest({ ...connection, model: "claude-haiku-4-5", claudeEffort: "low" }), { status: 400 });
});

test("browser sessions keep the selected level, invalid values leave other saved settings intact", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  let saved = settings;
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => JSON.stringify(saved) } });
  try {
    assert.deepEqual(readSettings(), settings);
    saved = { ...settings, claudeEffort: "high" };
    assert.deepEqual(readSettings(), saved);
    assert.equal(describeClaudeEffort(model, readSettings().claudeEffort, true), "High");
    saved = { ...settings, claudeEffort: "invalid" };
    assert.deepEqual(readSettings(), settings);
    assert.equal(describeClaudeEffort(model, undefined, true), "Low");
    assert.equal(describeClaudeEffort("claude-sonnet-5-5", undefined, true), "토론 모델 기본값 · 검색 Low");
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  }
});

test("Claude connection test, web search, continuation and all rounds use the reviewed effort or legacy low", async t => {
  const calls = [];
  const text = "기업별 근거";
  const source = { title: "자료", url: "https://example.org/source" };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (url.includes("anthropic.com")) {
      if (body.tools && body.messages.length === 1) return Response.json({ stop_reason: "pause_turn", content: [] });
      return Response.json({ stop_reason: "end_turn", content: [
        { type: "text", text, citations: [{ type: "web_search_result_location", ...source }] },
      ] });
    }
    if (url.includes("openai.com")) return Response.json({ status: "completed", output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ type: "output_text", text, annotations: [{ type: "url_citation", ...source, end_index: text.length }] }] },
    ] });
    return Response.json({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: {
      searchEntryPoint: { renderedContent: "<div>Google</div>" },
      groundingChunks: [{ web: { title: source.title, uri: source.url } }],
      groundingSupports: [{ segment: { text, endIndex: Buffer.byteLength(text) }, groundingChunkIndices: [0] }],
    } }] });
  });
  for (const claudeEffort of [undefined, "xhigh"]) {
    calls.length = 0;
    const signal = new AbortController().signal;
    await testProviderConnection(validateConnectionTestRequest({ ...connection, claudeEffort }), signal);
    const input = validateDebateRequest({ ...settings, topic: "기업 비교", mode: "live", research: true, researchTargets: ["기업"], claudeEffort });
    const events = [];
    await runDebate(input, event => events.push(event), signal);
    assert.equal(events.at(-1).hasErrors, false);
    const claude = calls.filter(body => body.model === model);
    assert.deepEqual(claude.map(body => !!body.tools), [false, true, true, false, false, false]);
    assert.ok(claude.every(body => body.output_config?.effort === (claudeEffort ?? "low")));
    assert.ok(calls.filter(body => body.model !== model).every(body => !body.output_config && !body.claudeEffort));
  }
});
