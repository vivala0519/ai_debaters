import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { callProvider } = loadModule("src/lib/server/providers.ts");
const { testProviderConnection } = loadModule("src/lib/server/connection-test.ts");

test("HTTP debate turns wait for user cancellation without adding a deadline", async t => {
  const controller = new AbortController();
  const signals = [];
  t.mock.method(globalThis, "fetch", (_url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const connections = [
    { providerId: "gpt", authMode: "api-key" },
    { providerId: "gpt", authMode: "chatgpt" },
    { providerId: "claude" },
    { providerId: "gemini", geminiAuthMode: "api-key" },
  ];
  const pending = connections.map(connection => callProvider({
    ...connection, model: "test", apiKey: "test", system: "Debate", prompt: "Round", signal: controller.signal,
  }));
  controller.abort();
  await Promise.all(pending.map(turn => assert.rejects(turn, error => error === controller.signal.reason)));
  assert.equal(signals.length, connections.length);
  assert.ok(signals.every(signal => signal === controller.signal));
});

test("HTTP connection checks still enforce their explicit 25-second deadline", async t => {
  const timeout = new AbortController();
  const timer = t.mock.method(AbortSignal, "timeout", () => timeout.signal);
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => {
    timeout.abort();
    signal.throwIfAborted();
  });
  const input = { providerId: "claude", model: "test", apiKey: "test" };
  await assert.rejects(testProviderConnection(input, new AbortController().signal), { status: 504 });
  assert.deepEqual(timer.mock.calls.map(call => call.arguments), [[25_000]]);
});
