import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { loadModule } from "./load-typescript.mjs";

const { MAX_PHOTO_BYTES, MAX_PHOTO_EDGE, PHOTO_PREFIX } = loadModule("src/lib/photo.ts");
// Match Next's ESM namespace when the test loader transpiles dynamic import to require().
const modules = { sharp: { default: sharp } };
const { readRequestJson, readDebateRequest, MAX_REQUEST_BYTES } = loadModule("src/lib/server/input.ts", modules);
const { parseHistoryDebate } = loadModule("src/lib/history.ts");
const base = { mode: "live", topic: "표에 보이는 추세를 설명해줘" };
const request = body => new Request("https://prism.example/api/debate", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Prism-Api-Key-Owner": "owner" },
  body: JSON.stringify(body),
});
const jpeg = async (width, height) => {
  const data = await sharp({ create: { width, height, channels: 3, background: "#124579" } }).jpeg().toBuffer();
  return PHOTO_PREFIX + data.toString("base64");
};

test("the photo byte allowance is exclusive to the attachment of a live debate", async () => {
  const image = await sharp({ create: { width: 480, height: 480, channels: 3, noise: { type: "gaussian" } } })
    .jpeg().toBuffer();
  const photo = PHOTO_PREFIX + image.toString("base64");
  assert.ok(photo.length > MAX_REQUEST_BYTES);
  assert.equal((await readDebateRequest(request({ ...base, photo }))).photo, photo);
  await assert.rejects(readRequestJson(request({ ...base, photo })), { status: 413 });
  const extra = "x".repeat(MAX_REQUEST_BYTES);
  await assert.rejects(readDebateRequest(request({ ...base, extra })), { status: 413 });
  await assert.rejects(readDebateRequest(request({ ...base, photo, extra })), { status: 413 });
  const oversized = Buffer.alloc(MAX_PHOTO_BYTES + 1);
  oversized.set([0xff, 0xd8, 0xff]);
  await assert.rejects(readDebateRequest(request({ ...base, photo: PHOTO_PREFIX + oversized.toString("base64") })), { status: 413 });
  await assert.rejects(readDebateRequest(request({ ...base, photo, mode: "demo" })), { status: 422 });
  await assert.rejects(readDebateRequest(request({ ...base, photo, topic: "  " })), { status: 400 });
  assert.ok(!("photo" in await readDebateRequest(request(base))));
});

test("malformed photos, remote links, corrupt JPEGs and oversized dimensions never reach AI services", async () => {
  const photo = await jpeg(16, 16);
  const { POST } = loadModule("src/app/api/debate/route.ts", {
    ...modules,
    "@/lib/server/site-auth": { requestSiteUser: async () => ({ id: "owner" }) },
    "@/lib/server/api-key-store": { readSavedApiKeys: async () => assert.fail("input must be checked first") },
    "@/lib/server/chatgpt-auth": {},
  });
  for (const invalid of [null, [photo], {}, "", "https://example.com/photo.jpg", "data:image/png;base64,abcd",
    photo + "\n", PHOTO_PREFIX + "/9j/2Q==", await jpeg(MAX_PHOTO_EDGE + 1, 2)]) {
    const response = await POST(request({ ...base, photo: invalid }));
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /base64/);
  }
});

test("all nine debate messages get the same photo separately from text, searches and history", async () => {
  const photo = await jpeg(MAX_PHOTO_EDGE, 64);
  const prompts = [], searches = [];
  const { POST } = loadModule("src/app/api/debate/route.ts", {
    ...modules,
    "@/lib/server/site-auth": { requestSiteUser: async () => ({ id: "owner" }) },
    "@/lib/server/api-key-store": { readSavedApiKeys: async () => ({ gpt: "g", claude: "c", gemini: "a" }) },
    "@/lib/server/chatgpt-auth": {},
    "./providers": { callProvider: async options => { prompts.push(options); return "발언"; } },
    "./product-research": { researchProduct: async options => {
      searches.push(options);
      return { content: "조사", sources: [{ title: "자료", url: "https://example.org" }] };
    } },
  });
  const response = await POST(request({ ...base, photo, research: true, position: "나의 관점" }));
  assert.equal(response.status, 200);
  const body = await response.text();
  const events = body.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(events.at(-1).type, "complete");
  assert.equal(searches.length, 3);
  assert.ok(searches.every(search => search.topic === base.topic && !("photo" in search)));
  assert.ok(!JSON.stringify(searches).includes(photo.slice(PHOTO_PREFIX.length)));
  assert.equal(prompts.length, 9);
  for (const id of ["gpt", "claude", "gemini"]) {
    assert.equal(prompts.filter(item => item.providerId === id).length, 3);
  }
  for (const options of prompts) {
    assert.equal(options.photo, photo);
    assert.ok(options.prompt.includes(base.topic) && options.prompt.includes("나의 관점"));
    assert.match(options.prompt, /첨부 사진/);
    assert.ok(!options.prompt.includes(photo.slice(PHOTO_PREFIX.length)));
  }
  assert.ok(!body.includes(photo.slice(PHOTO_PREFIX.length)));
  const entry = {
    ...base, position: "", createdAt: new Date().toISOString(), id: events[0].debateId,
    status: "complete", messages: events.filter(e => e.type === "message").map(e => e.message),
  };
  assert.equal(parseHistoryDebate(entry).messages.length, 9);
  assert.throws(() => parseHistoryDebate({ ...entry, photo }));
});
