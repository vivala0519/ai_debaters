import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { callProvider } = loadModule("src/lib/server/providers.ts");
const data = "/9j/2Q==";
const photo = `data:image/jpeg;base64,${data}`;
const prompt = "이 사진에 근거해 토론하세요.";
const base = { prompt, system: "토론 규칙", apiKey: "test", signal: new AbortController().signal };
const gptOutput = { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "답변" }] }] };

test("GPT API and plan share the native image input while keeping their different text and streaming formats", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return body.stream
      ? new Response(`data: ${JSON.stringify({ type: "response.completed", response: gptOutput })}\n\n`)
      : Response.json(gptOutput);
  });
  for (const authMode of ["api-key", "chatgpt"]) {
    const options = { ...base, providerId: "gpt", model: "gpt-6.2-astra", authMode };
    assert.equal(await callProvider({ ...options, photo }), "답변");
    assert.equal(await callProvider(options), "답변");
    const [image, text] = calls.splice(0);
    assert.deepEqual(image.input, [{ role: "user", content: [
      { type: "input_text", text: prompt },
      { type: "input_image", image_url: photo, detail: "auto" },
    ] }]);
    assert.equal(image.store, false);
    assert.equal(image.instructions, base.system);
    if (authMode === "chatgpt") {
      assert.equal(image.stream, true);
      assert.deepEqual(text.input, [{ role: "user", content: prompt }]);
    } else {
      assert.deepEqual(image.reasoning, { effort: "low" });
      assert.equal(text.input, prompt);
    }
  }
});

test("Claude and Gemini receive raw JPEG bytes with the prompt and preserve reasoning settings", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json(url.includes("anthropic.com")
      ? { content: [{ type: "text", text: "답변" }] }
      : { candidates: [{ content: { parts: [{ text: "답변" }] } }] });
  });
  for (const config of [
    { providerId: "claude", model: "claude-fable-5-2", claudeEffort: "xhigh" },
    { providerId: "gemini", model: "gemini-4-neon" },
  ]) {
    assert.equal(await callProvider({ ...base, ...config, photo }), "답변");
    assert.equal(await callProvider({ ...base, ...config }), "답변");
  }
  const [claude, claudeText, gemini, geminiText] = calls;
  assert.deepEqual(claude.messages, [{ role: "user", content: [
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
    { type: "text", text: prompt },
  ] }]);
  assert.deepEqual(claude.output_config, { effort: "xhigh" });
  assert.deepEqual(claudeText.messages, [{ role: "user", content: prompt }]);
  assert.deepEqual(gemini.contents, [{ role: "user", parts: [
    { inlineData: { mimeType: "image/jpeg", data } }, { text: prompt },
  ] }]);
  assert.deepEqual(gemini.generationConfig.thinkingConfig, { thinkingLevel: "low" });
  assert.deepEqual(geminiText.contents, [{ role: "user", parts: [{ text: prompt }] }]);
});

test("a rejected image is never exposed in errors or silently retried as text", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(photo, { status: 400 }));
  await assert.rejects(callProvider({ ...base, providerId: "gpt", model: "text-only", photo }), error => {
    assert.equal(error.status, 400);
    assert.match(error.message, /이미지 지원/);
    assert.ok(!error.message.includes(data));
    return true;
  });
  assert.equal(fetch.mock.callCount(), 1);
});
