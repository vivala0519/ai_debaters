import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const { createHistorySync } = loadModule("src/lib/history-sync.ts");

const debate = id => ({
  id, topic: id, position: "", mode: "demo", status: "complete",
  createdAt: "2026-01-01T00:00:00.000Z", messages: [],
});
const removed = debate("removed");
const survivor = debate("survivor");
const snapshot = (history, options = {}) => ({ enabled: true, history, generation: 0, clearedAt: null, ...options });

function client({ history, knownIds = [], respond }) {
  let disk = { history, metadata: { generation: 0, knownIds } };
  const requests = [];
  const sync = createHistorySync({
    read: () => disk.history,
    readMetadata: () => disk.metadata,
    write: (history, metadata) => { disk = { history, metadata }; },
    request: async init => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      requests.push({ method, body });
      const response = await respond(method, body, next => { disk = next; });
      return response instanceof Response ? response : Response.json(response);
    },
  });
  return { sync, requests, disk: () => disk };
}

test("single deletion removes only the selected cloud record and survives refresh", async () => {
  let remote = [survivor, removed];
  const { sync, disk, requests } = client({
    history: remote, knownIds: remote.map(item => item.id),
    respond(method, body) {
      if (method === "GET") return snapshot(remote);
      assert.equal(method, "DELETE");
      assert.deepEqual(body, { id: removed.id, generation: 0 });
      remote = [survivor];
      return snapshot(remote, { deletedIds: [removed.id] });
    },
  });
  const removal = sync.remove(removed.id);
  assert.equal(sync.getState().deletingId, removed.id);
  await removal;
  await sync.refresh();
  assert.equal(sync.getState().deletingId, null);
  assert.deepEqual(sync.getState().history, [survivor]);
  assert.deepEqual(disk().history, [survivor]);
  assert.deepEqual(requests.map(({ method }) => method), ["GET", "DELETE", "GET"]);
});

test("a second device drops an acknowledged deletion and keeps a newer tab acknowledgement", async () => {
  const { sync, requests } = client({
    history: [removed], knownIds: [removed.id],
    respond(method, body, writeDisk) {
      if (method === "GET") {
        writeDisk({ history: [removed, survivor], metadata: { generation: 0, knownIds: [removed.id, survivor.id] } });
        return snapshot([]);
      }
      assert.deepEqual(body.history, [survivor]);
      return snapshot([survivor]);
    },
  });
  await sync.refresh();
  assert.deepEqual(sync.getState().history, [survivor]);
  assert.deepEqual(requests.map(({ method }) => method), ["GET", "POST"]);
});

test("a stale unacknowledged upload is scrubbed from the cache by the server deletion marker", async () => {
  const { sync, disk, requests } = client({
    history: [removed],
    respond(method, body) {
      if (method === "GET") return snapshot([survivor]);
      assert.deepEqual(body.history, [removed]);
      return snapshot([survivor], { deletedIds: [removed.id] });
    },
  });
  await sync.refresh();
  await sync.refresh();
  assert.deepEqual(disk().history, [survivor]);
  assert.deepEqual(requests.map(({ method }) => method), ["GET", "POST", "GET"]);
});

test("deleting a local-only record persists locally without a cloud mutation", async () => {
  const { sync, disk, requests } = client({
    history: [removed, survivor],
    respond: () => snapshot([], { enabled: false }),
  });
  await sync.remove(removed.id);
  assert.deepEqual(disk().history, [survivor]);
  assert.deepEqual(requests.map(({ method }) => method), ["GET"]);
});

test("an older server or failed mutation leaves the selected history in place", async () => {
  const { sync, disk } = client({
    history: [removed],
    respond: () => snapshot([removed]),
  });
  await assert.rejects(sync.remove(removed.id), /삭제를 확인하지 못했습니다/);
  assert.equal(sync.getState().deletingId, null);
  assert.deepEqual(sync.getState().history, [removed]);
  assert.deepEqual(disk().history, [removed]);
});

test("single deletion retries the same ID after a concurrent generation change", async () => {
  let generation = 0;
  const { sync, requests } = client({
    history: [removed], knownIds: [removed.id],
    respond(method, body) {
      if (method === "GET") return snapshot(generation ? [survivor] : [removed], { generation });
      if (body.generation === 0) {
        generation = 1;
        return Response.json({ error: "세대가 변경되었습니다." }, { status: 409 });
      }
      return snapshot([survivor], { generation, deletedIds: [removed.id] });
    },
  });
  await sync.remove(removed.id);
  assert.deepEqual(sync.getState().history, [survivor]);
  assert.deepEqual(requests.filter(({ method }) => method === "DELETE").map(({ body }) => body), [
    { id: removed.id, generation: 0 }, { id: removed.id, generation: 1 },
  ]);
});
