import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { preparePhoto } = loadModule("src/lib/prepare-photo.ts");
const { MAX_PHOTO_EDGE, MAX_PHOTO_BYTES, MAX_PHOTO_FILE_BYTES, PHOTO_PREFIX } = loadModule("src/lib/photo.ts");

test("photo picker rejects unsupported, empty and oversized files before decoding", async () => {
  await assert.rejects(preparePhoto({ type: "image/svg+xml", size: 200 }), /JPG/);
  await assert.rejects(preparePhoto({ type: "image/jpeg", size: 0 }), /빈 파일/);
  await assert.rejects(preparePhoto({ type: "image/png", size: MAX_PHOTO_FILE_BYTES + 1 }), /20MB/);
});

function mockBrowser(t, image, sizes) {
  const calls = [];
  const context = {
    fillRect() { calls.push(this.fillStyle); },
    drawImage(source, x, y, width, height) { calls.push([width, height]); },
  };
  const canvas = {
    getContext() { return context; },
    toBlob(resolve, type, quality) {
      calls.push([type, quality]);
      resolve({ size: sizes.shift() ?? MAX_PHOTO_BYTES + 1 });
    },
  };
  globalThis.document = { createElement: () => canvas };
  globalThis.createImageBitmap = async () => ({ ...image, close() { calls.push("closed"); } });
  globalThis.FileReader = class {
    readAsDataURL() { this.result = PHOTO_PREFIX + "cGhvdG8="; this.onload(); }
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.createImageBitmap;
    delete globalThis.FileReader;
  });
  return { calls, canvas };
}

test("a large portrait is scaled proportionally onto white, then re-encoded to fit before preview", async t => {
  const { calls, canvas } = mockBrowser(t, { width: 1600, height: 3200 }, [MAX_PHOTO_BYTES + 1, MAX_PHOTO_BYTES]);
  const photo = await preparePhoto({ type: "image/png", size: MAX_PHOTO_FILE_BYTES });
  assert.equal(photo, PHOTO_PREFIX + "cGhvdG8=");
  assert.deepEqual(calls, [
    "#fff", [MAX_PHOTO_EDGE / 2, MAX_PHOTO_EDGE], "closed", ["image/jpeg", 0.92], ["image/jpeg", 0.82],
  ]);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

test("a small photo is never enlarged, and failed compression cannot send an oversized photo", async t => {
  const { calls, canvas } = mockBrowser(t, { width: 300, height: 150 }, []);
  await assert.rejects(preparePhoto({ type: "image/webp", size: 400 }), /압축/);
  assert.deepEqual(calls[1], [300, 150]);
  assert.equal(canvas.width, 0);
});

test("unreadable photos show an actionable local error", async t => {
  mockBrowser(t, {}, []);
  globalThis.createImageBitmap = async () => { throw new Error("corrupt bitmap"); };
  await assert.rejects(preparePhoto({ type: "image/jpeg", size: 1 }), /사진을 읽을 수 없습니다/);
});
