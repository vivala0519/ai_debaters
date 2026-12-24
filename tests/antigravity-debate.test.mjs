import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const input = {
  providerId: "gemini", model: "gemini-4-neon-xhigh", geminiAuthMode: "antigravity", apiKey: "",
};

function mockCli(execFile) {
  return {
    "node:path": { default: path },
    "node:child_process": { execFile },
    "node:fs/promises": {
      access: async () => {},
      readFile: async () => "{}",
      mkdtemp: async () => "mock-debate-dir",
      mkdir: async () => {},
      writeFile: async () => {},
      rm: async () => {},
    },
  };
}

test("Gemini debate responses have no process or CLI deadline, while connection tests stay bounded", async () => {
  const controller = new AbortController();
  const limits = [];
  const stubs = mockCli((_program, args, options, callback) => {
    assert.equal(options.signal, controller.signal);
    limits.push([options.timeout, args[args.indexOf("--print-timeout") + 1]]);
    callback(null, [
      JSON.stringify({ event: "init", init: { tools: [], agent: "agora-debater" } }),
      JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "OK" } }),
    ].join("\n"), "");
    return {};
  });
  const { callProvider } = loadModule("src/lib/server/providers.ts", stubs);
  const { testProviderConnection } = loadModule("src/lib/server/connection-test.ts", stubs);
  assert.equal(await callProvider({ ...input, signal: controller.signal, system: "Debate", prompt: "Round" }), "OK");
  assert.equal((await testProviderConnection(input, controller.signal)).ok, true);
  assert.deepEqual(limits, [[0, "0s"], [25_000, "25s"]]);
});

test("stopping a debate cancels the pending Gemini turn", async () => {
  const controller = new AbortController();
  const stubs = mockCli((_program, _args, { signal }, callback) => {
    signal.addEventListener("abort", () => callback(signal.reason, "", ""), { once: true });
    controller.abort();
    return {};
  });
  const { callProvider } = loadModule("src/lib/server/providers.ts", stubs);
  await assert.rejects(callProvider({ ...input, signal: controller.signal, system: "Debate", prompt: "Round" }),
    error => error === controller.signal.reason);
});
