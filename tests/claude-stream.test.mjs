import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { readClaudeResponse, ClaudeStreamError } = loadModule("src/lib/server/claude-stream.ts");
const signal = new AbortController().signal;
const frame = value => `event: ${value.type}\r\ndata: ${JSON.stringify(value)}\r\n\r\n`;
const block = (index, type, text = "") => frame({ type: "content_block_start", index, content_block: { type, text } });
const delta = (index, text) => frame({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
const reason = stop_reason => frame({ type: "message_delta", delta: { stop_reason } });
const stop = frame({ type: "message_stop" });
const headers = { "Content-Type": "text/event-stream; charset=utf-8" };

test("Claude SSE joins split UTF-8 and CRLF, ignoring hidden blocks, pings and unknown deltas", async () => {
  const body = [
    frame({ type: "message_start", message: { content: [] } }), ": keepalive\r\n\r\n",
    block(0, "thinking", "private"), delta(0, "private"), frame({ type: "ping" }),
    frame({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "private" } }),
    block(1, "redacted_thinking", "private"), block(2, "tool_use", "private"),
    block(3, "text", "주장"), delta(3, " 한 "), delta(3, "줄입니다."),
    frame({ type: "future_event", text: "private" }), block(4, "text"), delta(4, "근거"),
    frame({ type: "content_block_stop", index: 4 }), reason("max_tokens"), stop.trimEnd(),
  ].join("");
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(body)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers });
  assert.deepEqual(await readClaudeResponse(response, signal), { text: "주장 한 줄입니다.\n근거", stopReason: "max_tokens" });
});

test("Claude can exhaust tokens on thinking alone and can finish without waiting for the socket to close", async () => {
  const thinking = frame({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "a".repeat(2_100_000) } });
  let closed = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(block(0, "thinking") + thinking + reason("max_tokens") + stop)); },
    cancel() { closed = true; },
  }), { headers });
  assert.deepEqual(await readClaudeResponse(response, signal), { text: "", stopReason: "max_tokens" });
  assert.equal(closed, true);
  assert.deepEqual(await readClaudeResponse(new Response(delta(0, "정상") + reason("end_turn") + stop), signal),
    { text: "정상", stopReason: "end_turn" });
});

test("Claude never reports malformed, truncated or error streams as complete, retaining only the visible text", async () => {
  for (const ending of [
    "", reason("end_turn"), stop, "data: {secret\n\n",
    frame({ type: "error", error: { message: "secret" } }) + reason("end_turn") + stop,
  ]) {
    const body = block(0, "thinking", "secret") + block(1, "text") + delta(1, "일부") + ending;
    await assert.rejects(readClaudeResponse(new Response(body, { headers }), signal), error => {
      assert.ok(error instanceof ClaudeStreamError);
      assert.equal(error.partialText, "일부");
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  }
});

test("Claude cancellation interrupts a pending read and preserves the caller's reason", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  const pending = readClaudeResponse(new Response(stream, { headers }), controller.signal);
  controller.abort(new Error("cancelled"));
  await assert.rejects(pending, error => error === controller.signal.reason);
  assert.equal(cancelled, true);
  assert.equal(stream.locked, false);
});

test("Claude JSON compatibility preserves max_tokens status and filters all non-text blocks", async () => {
  const content = [{ type: "thinking", text: "secret" }, { type: "text", text: "답변" }];
  assert.deepEqual(await readClaudeResponse(Response.json({ content }), signal), { text: "답변", stopReason: "end_turn" });
  assert.deepEqual(await readClaudeResponse(Response.json({ content, stop_reason: "max_tokens" }), signal),
    { text: "답변", stopReason: "max_tokens" });
  await assert.rejects(readClaudeResponse(Response.json({ type: "error", error: { message: "secret" } }), signal), ClaudeStreamError);
});
