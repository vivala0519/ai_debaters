import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-typescript.mjs";

const origin = "http://localhost:3000";
const now = Date.now();
const debate = (id, timestamp = now - 1_000) => ({
  id, topic: id, position: "", createdAt: new Date(timestamp).toISOString(),
  mode: "demo", messages: [], status: "complete",
});

function fakeFirestore() {
  const documents = new Map();
  function document(path) {
    return {
      path,
      id: path.split("/").at(-1),
      collection: name => collection(`${path}/${name}`),
      get: async () => snapshot(document(path)),
      delete: async () => documents.delete(path),
    };
  }
  function snapshot(ref) {
    return { ref, id: ref.id, exists: documents.has(ref.path), data: () => documents.get(ref.path) };
  }
  function collection(path) {
    return {
      doc: id => document(`${path}/${id}`),
      get: async () => select(),
      orderBy: () => ({
        limit: cap => ({ get: async () => select(0, cap, true) }),
        offset: start => ({ limit: cap => ({ get: async () => select(start, cap, true) }) }),
      }),
    };
    function select(start, cap, ordered) {
      const matching = [...documents.keys()].filter(key => key.slice(0, key.lastIndexOf("/")) === path).map(key => snapshot(document(key)));
      if (ordered) matching.sort((a, b) => b.data().createdAt.localeCompare(a.data().createdAt));
      const docs = matching.slice(start, cap === undefined ? undefined : start + cap);
      return { docs, empty: docs.length === 0 };
    }
  }
  function writer() {
    const writes = [];
    return {
      set: (ref, data) => writes.push(() => documents.set(ref.path, data)),
      create: (ref, data) => writes.push(() => {
        assert.ok(!documents.has(ref.path));
        documents.set(ref.path, data);
      }),
      delete: ref => writes.push(() => documents.delete(ref.path)),
      update: (ref, patch) => writes.push(() => documents.set(ref.path, { ...documents.get(ref.path), ...patch })),
      commit: async () => { for (const write of writes) write(); },
    };
  }
  let transactions = Promise.resolve();
  return {
    documents,
    collection,
    runTransaction(operation) {
      const work = transactions.then(async () => {
        const transaction = writer();
        const result = await operation({
          ...transaction,
          get: target => target.get(),
          getAll: async (...refs) => refs.map(snapshot),
        });
        await transaction.commit();
        return result;
      });
      transactions = work.catch(() => {});
      return work;
    },
    batch: writer,
  };
}

test("a single delete removes the exact Firestore record and blocks racing and stale uploads for its owner", async () => {
  const db = fakeFirestore();
  const { createHistoryStore, createFirestoreHistoryRepository, HistoryConflictError } = loadModule("src/lib/server/history-store.ts", { "./firebase-admin": {} });
  const store = createHistoryStore(createFirestoreHistoryRepository(db), () => now);
  const one = debate("deleted"), two = debate("retained"), three = debate("new");
  await store.append("user-a", { generation: 0, history: [one, two] });
  await store.append("user-b", { generation: 0, history: [one] });

  const [removed, uploaded] = await Promise.all([
    store.remove("user-a", { generation: 0, id: one.id }),
    store.append("user-a", { generation: 0, history: [one, three, one] }),
  ]);
  assert.deepEqual(removed.deletedIds, [one.id]);
  assert.deepEqual(uploaded.deletedIds, [one.id]);
  assert.deepEqual((await store.get("user-a")).history.map(item => item.id).sort(), [three.id, two.id]);
  assert.deepEqual((await store.get("user-b")).history, [one]);
  assert.equal([...db.documents.keys()].filter(path => path.endsWith(`/debates/${one.id}`)).length, 1);
  assert.deepEqual((await store.remove("user-a", { generation: 0, id: one.id })).deletedIds, [one.id]);

  const cleared = await store.clear("user-a", { generation: 0 });
  assert.equal(cleared.generation, 1);
  assert.deepEqual(cleared.history, []);
  await assert.rejects(store.remove("user-a", { generation: 0, id: two.id }), HistoryConflictError);
  const newer = debate("new-after-clear", now + 1_000);
  const retried = await store.append("user-a", { generation: 1, history: [debate(one.id, now + 1_000), newer] });
  assert.deepEqual(retried.deletedIds, [one.id]);
  assert.deepEqual(retried.history, [newer]);
});

test("deletion validates ownership, origin and exact IDs while preserving clear-all and relay behavior", async () => {
  const calls = [];
  let signedIn = true;
  let relay = false;
  const base = { enabled: true, history: [], generation: 0, clearedAt: null };
  const { DELETE } = loadModule("src/app/api/history/route.ts", {
    "@/lib/server/site-auth": { requestSiteUser: async () => signedIn ? { id: "owner" } : null, siteOrigin: () => origin },
    "@/lib/server/history-relay": {
      HistoryRelayError: class extends Error {},
      relayHistoryRequest: async (_request, owner, input) => {
        if (!relay) return null;
        calls.push(["relay", owner, input]);
        return Response.json({ ...base, deletedIds: [input.id] });
      },
    },
    "@/lib/server/history-store": {
      HistoryConflictError: class extends Error {},
      removeHistoryDebate: async (owner, input) => { calls.push(["remove", owner, input]); return { ...base, deletedIds: [input.id] }; },
      clearHistory: async (owner, input) => { calls.push(["clear", owner, input]); return { ...base, generation: 1 }; },
    },
  });
  const request = (input, overrides = {}) => new Request(`${origin}/api/history`, {
    method: "DELETE", body: JSON.stringify(input),
    headers: { "Content-Type": "application/json", "X-Prism-History-Owner": "owner", Origin: origin, ...overrides },
  });
  const one = { generation: 0, id: "only-this-debate" };
  signedIn = false;
  assert.equal((await DELETE(request(one))).status, 401);
  signedIn = true;
  assert.equal((await DELETE(request(one, { "X-Prism-History-Owner": "other" }))).status, 409);
  assert.equal((await DELETE(request(one, { Origin: "https://elsewhere.example" }))).status, 403);
  for (const id of ["../other", "__id__", "", null]) assert.equal((await DELETE(request({ ...one, id }))).status, 400);
  assert.deepEqual(calls, []);

  assert.deepEqual(await (await DELETE(request(one))).json(), { ...base, deletedIds: [one.id] });
  assert.deepEqual(await (await DELETE(request({ generation: 0 }))).json(), { ...base, generation: 1 });
  relay = true;
  assert.deepEqual(await (await DELETE(request(one))).json(), { ...base, deletedIds: [one.id] });
  assert.deepEqual(calls, [["remove", "owner", one], ["clear", "owner", { generation: 0 }], ["relay", "owner", one]]);
});
