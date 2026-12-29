import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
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

function photoCli({ supportsImage = true, attemptTool = false, abort = false } = {}) {
  const controller = new AbortController();
  const files = new Map();
  const messages = [];
  const removed = [];
  const spawns = [];
  const stubs = mockCli(() => assert.fail("A photo must not fall back to text-only print mode"));
  stubs["node:fs/promises"].writeFile = async (file, content) => files.set(path.basename(file), content);
  stubs["node:fs/promises"].rm = async directory => removed.push(directory);
  stubs["node:child_process"].spawn = (_program, args, options) => {
    spawns.push({ args, options });
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stdin.once("finish", () => queueMicrotask(() => child.emit("close", 0)));
    const send = event => child.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...event }) + "\n");
    const update = payload => send({ method: "session/update", params: { sessionId: "test", update: payload } });
    const config = { mode: "default", model: "gemini-4-carbon", thought_level: "low" };
    child.stdin.on("data", chunk => {
      const message = JSON.parse(chunk);
      messages.push(message);
      const { id, method, params } = message;
      queueMicrotask(() => {
        if (method === "initialize") {
          send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: supportsImage } } } });
        } else if (method === "session/new" || method === "session/set_config_option") {
          if (params.configId) config[params.configId] = params.value;
          const configOptions = Object.entries(config).map(([id, currentValue]) => ({ id, currentValue }));
          send({ id, result: { sessionId: "test", configOptions } });
        } else if (method === "session/prompt") {
          if (abort) return controller.abort();
          if (attemptTool) {
            send({ id: 8, method: "session/request_permission", params: {
              sessionId: "test", toolCall: { name: "search_web" }, options: [{ kind: "allow_once", optionId: "yes" }],
            } });
            update({ sessionUpdate: "tool_call", toolCallId: "call", name: "search_web" });
            return;
          }
          update({ sessionUpdate: "user_message_chunk", content: params.prompt[0] });
          update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "사진 답변" } });
          send({ id, result: { stopReason: "end_turn" } });
        }
      });
    });
    return child;
  };
  const { callProvider } = loadModule("src/lib/server/providers.ts", stubs);
  const run = (base64 = "/9j/2Q==") => callProvider({
    ...input, signal: controller.signal, system: "Debate", prompt: "Round", photo: "data:image/jpeg;base64," + base64,
  });
  return { run, files, messages, removed, spawns, controller };
}

test("Gemini plan debate sends the photo inline with the selected model and effort, without tools or image files", async () => {
  const { run, files, messages, removed, spawns } = photoCli();
  const image = "/9j/" + "abcd".repeat(270_000);
  assert.equal(await run(image), "사진 답변");
  const [{ args, options }] = spawns;
  assert.equal(args[0], "acp");
  assert.ok(args.includes("--include-default-customizations=false"));
  assert.equal(options.shell, false);
  assert.equal(options.timeout, undefined);
  assert.equal(JSON.stringify(args).includes(image), false);
  for (const value of files.values()) assert.equal(value.includes(image), false);
  assert.match(files.get("agora-debater.md"), /tools: \[\]/);
  assert.match(files.get("deny-tools.cjs"), /decision:"deny"/);
  assert.equal(JSON.parse(files.get("settings.json")).useG1Credits, false);
  assert.deepEqual(messages[1].params._meta.agy.enabledTools, []);
  assert.deepEqual(messages[1].params.mcpServers, []);
  assert.doesNotMatch(messages[1].params._meta.antigravity.systemPrompt.append, /search_web/);
  assert.deepEqual(messages.slice(2, 4).map(({ params }) => [params.configId, params.value]), [
    ["model", "gemini-4-neon"], ["thought_level", "xhigh"],
  ]);
  assert.deepEqual(messages[4].params.prompt, [
    { type: "image", mimeType: "image/jpeg", data: image }, { type: "text", text: "Round" },
  ]);
  assert.deepEqual(removed, ["mock-debate-dir"]);
});

test("an old Gemini CLI never receives a photo or a silent text-only fallback", async () => {
  const { run, messages, removed } = photoCli({ supportsImage: false });
  await assert.rejects(run(), /사진 입력을 지원하지 않습니다/);
  assert.deepEqual(messages.map(message => message.method), ["initialize"]);
  assert.deepEqual(removed, ["mock-debate-dir"]);
});

test("Gemini photo debate denies even web search and rejects tool calls", async () => {
  const { run, messages, removed } = photoCli({ attemptTool: true });
  await assert.rejects(run(), /도구 사용/);
  assert.deepEqual(messages.at(-1).result, { outcome: { outcome: "cancelled" } });
  assert.deepEqual(removed, ["mock-debate-dir"]);
});

test("cancelling a photo debate stops Gemini ACP and removes its isolated profile", async () => {
  const { run, controller, removed } = photoCli({ abort: true });
  await assert.rejects(run(), error => error === controller.signal.reason);
  assert.deepEqual(removed, ["mock-debate-dir"]);
});
