import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { readPlanResponse } = loadModule("src/lib/server/plan-stream.ts");
class ProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
const { researchProduct } = loadModule("src/lib/server/product-research.ts", { "./providers": { ProviderError } });

const prose = "📦 제품 가격은 100원이다.";
const source = { title: "공식 사양표", url: "https://products.example/specs" };
const citation = { type: "url_citation", ...source, start_index: 0, end_index: Array.from(prose).length };
const searched = { type: "response.web_search_call.completed", output_index: 0 };
const textDelta = { type: "response.output_text.delta", output_index: 1, content_index: 0, delta: prose };
const annotation = { type: "response.output_text.annotation.added", output_index: 1, content_index: 0, annotation_index: 0, annotation: citation };
const completed = { type: "response.completed", response: { status: "completed" } };

function sse(events, eol = "\r\n") {
  // Deliver one byte at a time, including split CRLF and non-ASCII text.
  const bytes = new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}${eol}${eol}`).join(""));
  let cursor = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (cursor === bytes.length) controller.close();
      else controller.enqueue(bytes.subarray(cursor, ++cursor));
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

function searchWithPlan() {
  return researchProduct({
    providerId: "gpt", model: "gpt-6.2-sol", apiKey: "fake-oauth-token", authMode: "chatgpt",
    topic: "Alpha A와 Beta B 비교", signal: new AbortController().signal,
  });
}

test("ordinary plan streams preserve complete text across chunk and line boundaries", async () => {
  for (const eol of ["\n", "\r", "\r\n"]) {
    assert.equal(await readPlanResponse(sse([textDelta, completed], eol)), prose);
  }
  await assert.rejects(readPlanResponse(sse([textDelta])), /연결이 종료/);
});

test("ChatGPT plan requests force independent web search and show streamed citations in the right part", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init.headers.Authorization, "Bearer fake-oauth-token");
    assert.equal(init.headers.Accept, "text/event-stream");
    const body = JSON.parse(init.body);
    assert.equal(body.model, "gpt-6.2-sol");
    assert.ok(Array.isArray(body.input));
    assert.equal(body.input[0].role, "user");
    assert.match(body.input[0].content, /Alpha A와 Beta B 비교/);
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.tools[0].type, "web_search");
    assert.equal(body.tool_choice, "required");
    assert.equal(body.max_output_tokens, undefined);
    assert.equal(body.max_tool_calls, undefined);
    const finalOutput = { type: "message", content: [{ type: "output_text", text: `${prose} [99]`, annotations: [] }] };
    return sse([searched, textDelta, annotation, { ...completed, response: { status: "completed", output: [{ type: "web_search_call" }, finalOutput] } }]);
  });
  assert.deepEqual(await searchWithPlan(), { content: `${prose} [1] （99）`, sources: [source] });
  assert.equal(fetch.mock.callCount(), 1);
});

test("ChatGPT plan search accepts terminal citations and rejects unsupported, incomplete and ungrounded results", async t => {
  const output = [
    { type: "web_search_call", status: "completed" },
    { type: "message", content: [{ type: "output_text", text: prose, annotations: [citation] }] },
  ];
  const terminalOutput = { ...completed, response: { status: "completed", output } };
  const quotaError = { type: "error", code: "subscription_sharing_usage_limit_exceeded" };
  const results = [
    sse([terminalOutput]),
    sse([searched, textDelta, annotation]),
    sse([searched, textDelta, annotation, quotaError]),
    sse([textDelta, annotation, completed]),
    sse([searched, textDelta, completed]),
    Response.json({ error: { message: "upstream details", code: "subscription_sharing_unsupported_capability" } }, { status: 400 }),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => results.shift());
  assert.deepEqual(await searchWithPlan(), { content: `${prose} [1]`, sources: [source] });
  await assert.rejects(searchWithPlan(), /연결이 종료/);
  await assert.rejects(searchWithPlan(), { status: 429 });
  await assert.rejects(searchWithPlan(), /출처/);
  await assert.rejects(searchWithPlan(), /출처/);
  await assert.rejects(searchWithPlan(), { status: 400, message: /ChatGPT 플랜에서 웹 검색/ });
  assert.equal(fetch.mock.callCount(), 6);
});
