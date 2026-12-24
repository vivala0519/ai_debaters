import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { PROVIDERS } = loadModule("src/lib/debate.ts");
const { resolveSettings, validateDebateRequest } = loadModule("src/lib/server/input.ts");
const { safeResearchSource } = loadModule("src/lib/research.ts");
const input = { topic: "주 4일 근무제가 생산성에 미치는 영향은?", position: "private-position", mode: "live", research: true };
const settings = { providers: PROVIDERS, credentials: { gpt: "gpt-key", claude: "claude-key", gemini: "gemini-key" } };
const ids = PROVIDERS.map(({ id }) => id);
const source = { title: "공식 사양표", url: "https://products.example/specs" };
class ProviderError extends Error {}

function debateHarness(researchProduct, debateSettings = settings) {
  const prompts = [];
  const events = [];
  const { runDebate } = loadModule("src/lib/server/debate-engine.ts", {
    "./product-research": { researchProduct },
    "./providers": {
      ProviderError,
      callProvider: async args => {
        prompts.push(args);
        return `Debate answer from ${args.providerId}`;
      },
    },
  });
  return { prompts, events, run: (request = input, signal = new AbortController().signal) => runDebate(request, event => events.push(event), signal, debateSettings) };
}

test("three independent searches start before round one and use the selected model and key", async () => {
  const calls = [];
  const completions = [];
  const { prompts, events, run } = debateHarness(args => {
    calls.push(args);
    return new Promise(resolve => completions.push(() => resolve({ content: `Only ${args.providerId} researched this.`, sources: [source] })));
  });
  const debate = run();
  assert.deepEqual(calls.map(call => call.providerId), ids);
  assert.deepEqual(events.map(event => event.type), ["start", "research-start"]);
  for (const [i, call] of calls.entries()) {
    const provider = PROVIDERS[i];
    assert.equal(call.topic, input.topic);
    assert.equal(call.model, provider.model);
    assert.equal(call.apiKey, settings.credentials[provider.id]);
    assert.equal(call.position, undefined);
  }
  completions[2]();
  await Promise.resolve();
  assert.equal(prompts.length, 0);
  completions[0](); completions[1]();
  await debate;
  const firstRound = events.findIndex(event => event.type === "round-start");
  assert.equal(events.slice(0, firstRound).filter(event => event.type === "research-result").length, 3);
  assert.equal(prompts.length, 9);
  for (const prompt of prompts) {
    assert.ok(prompt.prompt.includes(input.topic));
    assert.doesNotMatch(prompt.prompt, /제품 조사|가격의 지역|가격과 사양/);
    for (const id of ids) {
      assert.equal(prompt.prompt.includes(`Only ${id} researched this.`), id === prompt.providerId && id !== "gemini");
    }
    assert.ok(!prompt.prompt.includes(source.url));
  }
});

test("an unavailable search reports the specific participant and preserves the other research and debate", async () => {
  const { prompts, events, run } = debateHarness(async ({ providerId }) => {
    if (providerId === "claude") throw new ProviderError("검색 한도를 확인해주세요.");
    return { content: "사양 확인", sources: [source] };
  });
  await run();
  assert.equal(prompts.length, 9);
  const results = events.filter(event => event.type === "research-result").map(event => event.finding);
  assert.equal(results.filter(result => result.status === "complete").length, 2);
  assert.deepEqual(results.find(result => result.providerId === "claude"), {
    providerId: "claude", status: "error", content: "", sources: [], error: "검색 한도를 확인해주세요.",
  });
  assert.equal(events.at(-1).hasErrors, true);
});

test("an ordinary debate skips searches and demo mode rejects research", async () => {
  const { events, run } = debateHarness(() => assert.fail("Unexpected product search"));
  await run({ ...input, research: false });
  assert.ok(!events.some(event => event.type.startsWith("research-")));
  assert.throws(() => validateDebateRequest({ ...input, mode: "demo" }), { status: 422 });
  assert.throws(() => validateDebateRequest({ ...input, research: "true" }), { status: 400 });
});

test("research routes verified GPT and Gemini plan connections separately from Claude's API key", async () => {
  const request = validateDebateRequest({
    ...input,
    gptAuthMode: "chatgpt",
    geminiAuthMode: "antigravity",
    credentials: { gpt: "unused-gpt-key", claude: "claude-key", gemini: "unused-google-key" },
    models: { gpt: "gpt-6.2-sol", gemini: "gemini-4-carbon", claude: "claude-sonnet-5" },
  });
  assert.throws(() => resolveSettings(request, undefined, true, false), { status: 401 });
  assert.throws(() => resolveSettings(request, "verified-gpt-plan-token", false, false), { status: 403 });
  const planSettings = resolveSettings(request, "verified-gpt-plan-token", true, false);
  const calls = [];
  const { events, run, prompts } = debateHarness(async ({ signal, topic, ...args }) => {
    calls.push(args);
    assert.equal(signal.aborted, false);
    assert.equal(topic, request.topic);
    return { content: `${args.providerId}의 근로시간 통계 [1]`, sources: [source] };
  }, planSettings);
  await run(request);
  assert.deepEqual(calls, [
    { providerId: "gpt", model: "gpt-6.2-sol", authMode: "chatgpt", apiKey: "verified-gpt-plan-token" },
    { providerId: "claude", model: "claude-sonnet-5", authMode: undefined, apiKey: "claude-key" },
    { providerId: "gemini", model: "gemini-4-carbon", authMode: "antigravity", apiKey: "" },
  ]);
  assert.equal(events.filter(event => event.type === "research-result" && event.finding.status === "complete").length, 3);
  for (const prompt of prompts) {
    for (const id of ids) assert.equal(prompt.prompt.includes(`${id}의 근로시간 통계 [1]`), id === prompt.providerId);
  }
});

test("structured source links require safe absolute HTTP or HTTPS URLs", () => {
  assert.deepEqual(safeResearchSource("사양", source.url), { title: "사양", url: source.url });
  assert.deepEqual(safeResearchSource("", source.url), { title: "products.example", url: source.url });
  for (const url of ["javascript:alert(1)", "//products.example/specs", "https://user:secret@products.example", "https://products.example/\nabc", "https://products.example/<x>"]) {
    assert.equal(safeResearchSource("사양", url), null);
  }
});

const { researchProduct } = loadModule("src/lib/server/product-research.ts", { "./providers": { ProviderError } });

test("every web search researches the topic independently of product comparisons and uses debate cancellation", async t => {
  const controller = new AbortController();
  const pendingSignals = [];
  const requests = [];
  function awaitCancellation(signal) {
    pendingSignals.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }
  t.mock.method(globalThis, "fetch", (_url, init) => {
    requests.push(init.body);
    return awaitCancellation(init.signal);
  });
  const { researchProduct: research } = loadModule("src/lib/server/product-research.ts", {
    "./providers": { ProviderError },
    "./antigravity": {
      LocalCliError: class extends Error {},
      searchLocalGemini: options => {
        assert.equal(Object.hasOwn(options, "timeoutMs"), false);
        requests.push(options.system + options.prompt);
        assert.doesNotMatch(options.system, /일반 텍스트|링크나 출처 번호를 직접/);
        return awaitCancellation(options.signal);
      },
    },
  });
  const connections = [
    { providerId: "gpt", authMode: "api-key" },
    { providerId: "gpt", authMode: "chatgpt" },
    { providerId: "claude", authMode: "api-key" },
    { providerId: "gemini", authMode: "api-key" },
    { providerId: "gemini", authMode: "antigravity" },
  ];
  const reason = new DOMException("Debate stopped", "AbortError");
  const checks = connections.map(connection => assert.rejects(research({
    ...connection, model: "test-model", apiKey: "test", topic: input.topic, signal: controller.signal,
  }), error => error === reason));
  controller.abort(reason);
  await Promise.all(checks);
  assert.equal(pendingSignals.length, connections.length);
  assert.ok(pendingSignals.every(signal => signal === controller.signal));
  assert.equal(requests.length, connections.length);
  for (const request of requests) {
    assert.ok(request.includes(input.topic));
    assert.ok(!request.includes(input.position));
    assert.doesNotMatch(request, /제품|가격과 사양|제조사|판매처/);
  }
});

test("provider-native tools attach real citations to the matching text and preserve Unicode offsets", async t => {
  const text = "📦 제품 가격은 100원이다.";
  const geminiSuggestions = '<div class="container"><a href="https://www.google.com/search?q=price">price</a></div>';
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, headers: init.headers });
    if (url === "https://api.openai.com/v1/responses") {
      return Response.json({ status: "completed", output: [
        { type: "web_search_call", status: "completed" },
        { type: "message", content: [{ type: "output_text", text: `${text} [99]`, annotations: [{ type: "url_citation", ...source, end_index: Array.from(text).length }] }] },
      ] });
    }
    if (url === "https://api.anthropic.com/v1/messages") {
      if (body.messages.length === 1) return Response.json({ stop_reason: "pause_turn", content: [{ type: "server_tool_use", name: "web_search", input: { query: "product price" } }] });
      assert.equal(body.messages[1].content[0].type, "server_tool_use");
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text, citations: [{ type: "web_search_result_location", ...source }] }] });
    }
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] }, groundingMetadata: {
      searchEntryPoint: { renderedContent: geminiSuggestions },
      groundingChunks: [{ web: { title: source.title, uri: source.url } }],
      groundingSupports: [{ segment: { startIndex: 0, endIndex: Buffer.byteLength(text), text }, groundingChunkIndices: [0] }],
    } }] });
  });

  for (const { id, model } of PROVIDERS) {
    const result = await researchProduct({ providerId: id, model, apiKey: settings.credentials[id], topic: input.topic, signal: new AbortController().signal });
    assert.ok(result.content.startsWith(`${text} [1]`));
    assert.ok(!result.content.includes("[99]"));
    assert.deepEqual(result.sources, [source]);
    assert.equal(result.searchEntryPoint, id === "gemini" ? geminiSuggestions : undefined);
  }
  assert.equal(requests[0].body.tools[0].type, "web_search");
  assert.equal(requests[1].body.tools[0].name, "web_search");
  assert.deepEqual(requests[3].body.tools, [{ google_search: {} }]);
  assert.deepEqual(requests.map(request => request.headers.Authorization || request.headers["x-api-key"] || request.headers["x-goog-api-key"]), ["Bearer gpt-key", "claude-key", "claude-key", "gemini-key"]);
});

test("uncited prose and unsafe upstream links cannot appear as a successful search", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ status: "completed", output: [
    { type: "web_search_call", status: "completed" },
    { type: "message", content: [{ type: "output_text", text: "단정 [1]", annotations: [{ type: "url_citation", title: "Bad", url: "javascript:alert(1)", end_index: 2 }] }] },
  ] }));
  await assert.rejects(researchProduct({ providerId: "gpt", model: PROVIDERS[0].model, apiKey: "test", topic: input.topic, signal: new AbortController().signal }), /출처/);
});

test("an older history server still receives normal debates and research uploads when it is upgraded", async () => {
  const { createHistorySync } = loadModule("src/lib/history-sync.ts");
  const base = { topic: input.topic, position: "", mode: "live", status: "complete", createdAt: new Date().toISOString(), messages: [] };
  const regular = { ...base, id: "regular" };
  const gptFinding = { providerId: "gpt", status: "complete", content: "가격 100원 [1]", sources: [source] };
  const research = { ...base, id: "research", research: [gptFinding, { ...gptFinding, providerId: "gemini", searchEntryPoint: "live-only" }] };
  let disk = [regular, research];
  let capability = false;
  const remote = [];
  const sync = createHistorySync({
    read: () => disk,
    write: history => { disk = history; },
    request: async options => {
      if (options.method === "POST") {
        const { history } = JSON.parse(options.body);
        if (!capability) assert.ok(history.every(item => !item.research));
        remote.push(...history);
      }
      return Response.json({ enabled: true, history: remote, generation: 0, clearedAt: null, ...(capability ? { researchSupported: true } : {}) });
    },
  });
  await sync.refresh();
  assert.deepEqual(remote, [regular]);
  assert.deepEqual(disk.find(item => item.id === "research").research, [gptFinding]);
  capability = true;
  await sync.refresh();
  assert.deepEqual(remote.find(item => item.id === "research").research, [gptFinding]);
  assert.equal(sync.getState().error, null);

  const { GET } = loadModule("src/app/api/history/route.ts", {
    "@/lib/server/history-store": { getHistory: async () => ({ enabled: true, history: remote, generation: 0, clearedAt: null }) },
    "@/lib/server/site-auth": { requestSiteUser: async () => ({ id: "owner" }) },
    "@/lib/server/history-relay": { relayHistoryRequest: async () => null },
  });
  const get = async headers => (await GET(new Request("https://prism.example/api/history", { headers: { "X-Prism-History-Owner": "owner", ...headers } }))).json();
  const legacy = await get();
  assert.equal(legacy.researchSupported, undefined);
  assert.ok(legacy.history.every(item => !item.research));
  const current = await get({ "X-Prism-History-Research": "1" });
  assert.equal(current.researchSupported, true);
  assert.deepEqual(current.history.find(item => item.id === "research").research, [gptFinding]);
});
