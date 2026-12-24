import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { PROVIDERS } = loadModule("src/lib/debate.ts");
const { validateDebateRequest } = loadModule("src/lib/server/input.ts");
const { parseHistoryUpload, validSavedResearch } = loadModule("src/lib/history.ts");
const { debateMarkdown } = loadModule("src/lib/client-store.ts");
const { summarizeResearchItems } = loadModule("src/lib/research.ts");
const targets = Array.from({ length: 8 }, (_, index) => `모델 ${index + 1}`);
const request = { mode: "live", research: true, topic: targets.join(", ") + " 비교", position: "입론 비공개", researchTargets: targets };
const settings = { providers: PROVIDERS, credentials: { gpt: "plan", claude: "api", gemini: "" }, gptAuthMode: "chatgpt", geminiAuthMode: "antigravity" };
const source = name => ({ title: name, url: "https://example.org/" + encodeURIComponent(name) });
const evidence = (target, id) => ({ content: `${target}의 ${id} 근거 [1] [2]`, sources: [source(target), source("shared")] });
class ProviderError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function harness(researchProduct, config = settings) {
  const prompts = [], events = [];
  const { runDebate } = loadModule("src/lib/server/debate-engine.ts", {
    "./product-research": { researchProduct },
    "./providers": {
      ProviderError,
      callProvider: async options => { prompts.push(options); return "토론 발언"; },
    },
  });
  return {
    events, prompts,
    run: (signal = new AbortController().signal) => runDebate(validateDebateRequest({ ...request,
      gptAuthMode: config.gptAuthMode, geminiAuthMode: config.geminiAuthMode }), event => events.push(event), signal, config),
  };
}

test("the API accepts the reviewed list only for live web search and enforces shared constraints", () => {
  const validate = researchTargets => validateDebateRequest({ ...request, researchTargets });
  assert.deepEqual(validate([" edited ", "another"]).researchTargets, ["edited", "another"]);
  assert.equal(validate([]).researchTargets, undefined);
  for (const invalid of [null, {}, "A", [4], [null], ["aaa", "AAA"], ["a\nb"], [" "], ["a".repeat(161)], Array(17).fill("A")]) {
    assert.throws(() => validate(invalid), { status: 400 });
  }
  assert.throws(() => validateDebateRequest({ ...request, research: false }), { status: 400 });
  assert.throws(() => validateDebateRequest({ ...request, mode: "demo" }), { status: 422 });
});

test("the debate route streams targeted, provider-cited results and retries only a missing native citation", async t => {
  const calls = [], prompts = [];
  const { POST } = loadModule("src/app/api/debate/route.ts", {
    "@/lib/server/site-auth": { requestSiteUser: async () => ({ id: "owner" }) },
    "@/lib/server/api-key-store": { readSavedApiKeys: async () => ({ gpt: "a", claude: "b", gemini: "c" }) },
    "@/lib/server/chatgpt-auth": {},
    "./providers": { ProviderError, callProvider: async options => { prompts.push(options); return "토론"; } },
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const prompt = body.input ?? body.messages?.[0].content ?? body.contents[0].parts[0].text;
    const target = JSON.parse(prompt.split("\n").at(-1).split(": ")[1]);
    const retry = prompt.includes("이전 검색");
    const text = target + "의 사양은 1kg입니다.";
    const link = source(target);
    calls.push({ url, prompt, target, retry });
    if (url.includes("anthropic.com")) {
      const citations = target === targets[7] && !retry ? [] : [{ type: "web_search_result_location", ...link }];
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text, citations }] });
    }
    if (url.includes("openai.com")) return Response.json({ status: "completed", output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ type: "output_text", text, annotations: [{ type: "url_citation", ...link, end_index: text.length }] }] },
    ] });
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] }, groundingMetadata: {
      searchEntryPoint: { renderedContent: '<a href="https://www.google.com/search?q=spec">spec</a>' },
      groundingChunks: [{ web: { title: target, uri: link.url } }],
      groundingSupports: [{ segment: { text, endIndex: Buffer.byteLength(text) }, groundingChunkIndices: [0] }],
    } }] });
  });
  const response = await POST(new Request("https://prism.example/api/debate", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Prism-Api-Key-Owner": "owner" }, body: JSON.stringify(request),
  }));
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  assert.equal(calls.length, 25);
  assert.ok(calls.every(call => !call.prompt.includes(request.position)));
  assert.deepEqual(calls.filter(c => c.retry).map(c => c.target), [targets[7]]);
  const completed = events.filter(e => e.item?.status === "verified");
  assert.equal(completed.length, 24);
  assert.ok(completed.every(e => e.item.sources[0].url === source(e.item.target).url));
  assert.equal(prompts.length, 9);
  assert.equal(events.at(-1).type, "complete");
  assert.equal(events.at(-1).hasErrors, false);
});

test("8/8, 6/8 and 3/8 trigger only 0, 2 and 5 retries before debate and preserve provider isolation", async () => {
  const first = { gpt: 8, claude: 6, gemini: 3 };
  const active = { gpt: 0, claude: 0, gemini: 0 };
  const calls = [];
  const { events, prompts, run } = harness(async options => {
    const { providerId, target, retry } = options;
    calls.push(options);
    active[providerId]++;
    await new Promise(resolve => setImmediate(resolve));
    active[providerId]--;
    if (targets.indexOf(target) >= first[providerId] && !retry) return { content: target, sources: [] };
    if (providerId === "gemini" && target === targets[7]) throw new ProviderError("근거 부족");
    return evidence(target, providerId);
  });
  const debate = run();
  assert.deepEqual(active, { gpt: 2, claude: 2, gemini: 2 });
  await debate;
  assert.deepEqual(events[1], { type: "research-start", targets });
  const firstRound = events.findIndex(e => e.type === "round-start");
  assert.equal(events.slice(0, firstRound).filter(e => e.type === "research-result").length, 3);
  assert.equal(events.slice(firstRound).some(e => e.type.startsWith("research-")), false);
  assert.equal(calls.length, 31);
  assert.equal(prompts.length, 9);
  for (const { id, model } of PROVIDERS) {
    const own = calls.filter(c => c.providerId === id);
    assert.ok(own.every(c => c.model === model && c.apiKey === settings.credentials[id] && !c.position));
    assert.ok(own.every(c => c.authMode === ({ gpt: "chatgpt", claude: undefined, gemini: "antigravity" })[id]));
    assert.deepEqual(own.filter(c => !c.retry).map(c => c.target), targets);
    assert.deepEqual(own.filter(c => c.retry).map(c => c.target), targets.slice(first[id]));
    const progress = events.filter(e => e.type === "research-progress" && e.providerId === id).map(e => e.item);
    assert.deepEqual(progress.filter(i => i.status === "retrying").map(i => i.target), targets.slice(first[id]));
    assert.equal(progress.filter(i => i.status === "verified").length, id === "gemini" ? 7 : 8);
    const finding = events.find(e => e.finding?.providerId === id).finding;
    assert.equal(finding.status, "complete");
    assert.equal(finding.sources.length, id === "gemini" ? 8 : 9);
    assert.equal(finding.content.includes("모델 8 — 확인 불가"), id === "gemini");
    for (const prompt of prompts) {
      assert.equal(prompt.prompt.includes(id + " 근거"), prompt.providerId === id);
      assert.ok(!prompt.prompt.includes("example.org"));
    }
  }
});

test("a sibling model, non-answer or invalid link cannot count as verified, even on retry", async () => {
  const list = ["Galaxy S25", "Galaxy S25 Ultra", "A1", "A10", "C", "D", "E"];
  const answers = ["Galaxy S25 Ultra는 1,000원", "Galaxy S25 Ultra는 1,000원", "A10 가격", "A10 가격", "C의 가격은 확인 불가", "D 가격", "다른 상품 [1]\nE만 확인"];
  const { searchResearchItems } = loadModule("src/lib/server/research-items.ts", {
    "./product-research": { researchProduct: async ({ target }) => ({
      content: answers[list.indexOf(target)] + (target === "E" ? "" : " [1]"),
      sources: [target === "D" ? { url: "javascript:alert(1)" } : source(target)],
    }) },
  });
  const progress = [];
  const result = await searchResearchItems({ providerId: "gpt", signal: new AbortController().signal }, list, item => progress.push(item));
  assert.deepEqual(progress.filter(i => i.status === "verified").map(i => i.target), ["Galaxy S25 Ultra", "A10"]);
  assert.equal(progress.filter(i => i.status === "unavailable").length, 5);
  assert.equal(result.sources.length, 2);
});

test("quota errors stop queued searches for that provider, while Gemini API results stay live-only", async () => {
  const calls = [];
  const { run, events, prompts } = harness(async ({ providerId, target }) => {
    calls.push(providerId);
    if (providerId === "claude") throw new ProviderError("검색 한도", 429);
    return { ...evidence(target, providerId), ...(providerId === "gemini" ? { searchEntryPoint: "suggestions:" + target } : {}) };
  }, { ...settings, geminiAuthMode: "api-key" });
  await run();
  assert.equal(calls.filter(id => id === "claude").length, 2);
  assert.equal(events.filter(e => e.providerId === "claude" && e.item.status === "unavailable").length, 8);
  assert.equal(events.filter(e => e.providerId === "gemini" && e.item.searchEntryPoint === "suggestions:" + e.item.target).length, 8);
  assert.ok(prompts.every(p => !p.prompt.includes("gemini 근거")));
  assert.equal(prompts.length, 9);
  assert.equal(events.at(-1).hasErrors, true);
  assert.deepEqual(validSavedResearch(events.flatMap(e => e.finding ? [e.finding] : [])).map(e => e.providerId).sort(), ["claude", "gpt"]);
});

test("stopping cancels pending searches and prevents queued calls, retries and debate", async () => {
  const controller = new AbortController();
  let count = 0;
  const { run, events, prompts } = harness(({ signal }) => {
    count++;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const pending = run(controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(count, 6);
  assert.equal(prompts.length, 0);
  assert.equal(events.some(e => e.type === "research-result" || e.type === "round-start"), false);
});

test("saved and exported results renumber and deduplicate links beyond eight, preserving interrupted items", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ target: "Item" + i, status: "verified", ...evidence("Item" + i, "GPT") }));
  items.push({ target: "미완료 [1]", status: "searching" });
  const finding = summarizeResearchItems("gpt", items);
  assert.equal(finding.sources.length, 13);
  assert.match(finding.content, /Item11의 GPT 근거 \[13\] \[2\]/);
  assert.ok(finding.content.includes("미완료 （1） — 검색 중지"));
  const saved = { id: "test", mode: "live", topic: "검색", position: "", status: "stopped", createdAt: new Date().toISOString(), messages: [], research: [finding] };
  assert.deepEqual(parseHistoryUpload({ generation: 0, history: [saved] }).history[0], saved);
  const markdown = debateMarkdown(saved);
  assert.ok(markdown.includes(String.raw`[\[13\]](<https://example.org/Item11>)`));
});
