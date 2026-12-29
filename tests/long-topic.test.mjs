import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { PROVIDERS } = loadModule("src/lib/debate.ts");
const { prepareDebateStart } = loadModule("src/lib/debate-start.ts");
const { readDebateRequest, readRequestJson, validateDebateRequest, MAX_DEBATE_REQUEST_BYTES } = loadModule("src/lib/server/input.ts");
const { parseHistoryUpload, HISTORY_DOCUMENT_BYTES } = loadModule("src/lib/history.ts");
const { suggestResearchTargets, researchTargetsError } = loadModule("src/lib/research-targets.ts");
const { buildPrompt } = loadModule("src/lib/server/debate-engine.ts");
const topic = '비교 자료, "검토할 항목"\n'.repeat(3000) + "마지막 질문";
const request = data => new Request("https://prism.example/api/debate", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});

test("a long Korean topic reaches review, each participant and synced history intact", async () => {
  const review = prepareDebateStart(topic, "", "live", null, {
    providers: PROVIDERS, apiKeys: { enabled: false }, availableProviders: PROVIDERS.map(p => p.id),
  });
  assert.equal(review.ready, true);
  const input = await readDebateRequest(request({ ...review.request, research: true }));
  assert.equal(input.topic, topic);
  assert.deepEqual(suggestResearchTargets(topic), []);
  for (const provider of PROVIDERS) {
    for (const round of [1, 2, 3]) {
      assert.ok(buildPrompt(input, provider, round, []).includes(JSON.stringify(topic)));
    }
  }
  const debate = {
    id: "long", topic, position: "", mode: "live", createdAt: new Date().toISOString(), messages: [], status: "complete",
  };
  const upload = value => parseHistoryUpload({ history: [{ ...debate, topic: value }], generation: 0 });
  assert.equal(upload(topic).history[0].topic, topic);
  assert.throws(() => upload("가".repeat(HISTORY_DOCUMENT_BYTES / 3 + 1)), { status: 413 });
  for (const invalid of ["  ", null, 42]) assert.throws(() => upload(invalid), { status: 400 });
});

test("only debate topics get extra space and other validation stays in effect", async () => {
  const data = { mode: "live", topic: "가".repeat(400_000) };
  assert.equal((await readDebateRequest(request(data))).topic, data.topic);
  await assert.rejects(readRequestJson(request(data)), { status: 413 });
  await assert.rejects(readDebateRequest(request({ ...data, topic: "x".repeat(MAX_DEBATE_REQUEST_BYTES) })), { status: 413 });
  for (const invalid of ["", " \n ", undefined, {}, 42]) {
    assert.throws(() => validateDebateRequest({ ...data, topic: invalid }), { status: 400 });
  }
  assert.throws(() => validateDebateRequest({ ...data, position: "x".repeat(4001) }), { status: 400 });
  assert.ok(researchTargetsError(Array.from({ length: 16 }, (_, index) => String(index).padEnd(130, "가"))));
});
