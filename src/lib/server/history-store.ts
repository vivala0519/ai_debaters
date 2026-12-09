import "server-only";
import { createHash } from "node:crypto";
import type { Firestore } from "firebase-admin/firestore";
import { HISTORY_LIMIT, HistoryInputError, mergeHistory, parseHistoryClear, parseHistoryDebate, parseHistoryDelete, parseHistoryUpload, type HistorySnapshot, type SavedDebate } from "../history";
import { firebaseAdminConfigurationPresent, firebaseAdminConfigured, historyFirestore } from "./firebase-admin";

const STORE_ERROR = "토론 기록을 동기화하지 못했습니다. 서버 설정과 연결을 확인해주세요.";
const COLLECTION = "prismHistory";
type HistoryState = Pick<HistorySnapshot, "history" | "generation" | "clearedAt">;
type Metadata = { version: 1; generation: number; clearedAt: number | null; revision: number; cleanupPending: boolean };
type HistoryChange =
  | { kind: "append"; generation: number; history: SavedDebate[] }
  | { kind: "remove"; generation: number; id: string }
  | { kind: "clear"; generation: number; clearedAt: number };

export class HistoryStoreError extends Error {
  readonly status = 503;
  constructor() { super(STORE_ERROR); this.name = "HistoryStoreError"; }
}

export class HistoryConflictError extends Error {
  readonly status = 409;
  constructor() { super("다른 기기에서 기록이 변경되었습니다. 최신 기록을 다시 불러와주세요."); this.name = "HistoryConflictError"; }
}

// A repository must serialize each owner's read-modify-write operations. Reads
// include metadata and records from the same transaction snapshot.
export interface HistoryRepository {
  read(documentId: string): Promise<HistoryState>;
  update(documentId: string, change: HistoryChange): Promise<string[]>;
  cleanup(documentId: string): Promise<void>;
}

const emptyState = (): HistoryState => ({ history: [], generation: 0, clearedAt: null });
const snapshot = (state: HistoryState, enabled = true): HistorySnapshot => ({ enabled, ...state });
const userDocumentId = (userId: string) => {
  if (!userId || userId.length > 128) throw new HistoryStoreError();
  return createHash("sha256").update(userId).digest("hex");
};

function sanitizeState(state: HistoryState, now = Date.now()): HistoryState {
  if (!Number.isSafeInteger(state.generation) || state.generation < 0 || (state.clearedAt !== null && (!Number.isSafeInteger(state.clearedAt) || state.clearedAt < 0)) || !Array.isArray(state.history) || state.history.length > HISTORY_LIMIT) throw new HistoryStoreError();
  return { generation: state.generation, clearedAt: state.clearedAt, history: state.history.map(debate => parseHistoryDebate(debate, now)) };
}

export function createHistoryStore(repository: HistoryRepository, now = Date.now) {
  return {
    async get(userId: string): Promise<HistorySnapshot> {
      try { return snapshot(sanitizeState(await repository.read(userDocumentId(userId)), now())); }
      catch { throw new HistoryStoreError(); }
    },
    async append(userId: string, input: unknown): Promise<HistorySnapshot> {
      const upload = parseHistoryUpload(input, now());
      try {
        const owner = userDocumentId(userId);
        const deletedIds = await repository.update(owner, { kind: "append", ...upload });
        await repository.cleanup(owner);
        const state = snapshot(sanitizeState(await repository.read(owner), now()));
        return deletedIds.length ? { ...state, deletedIds } : state;
      } catch (error) {
        if (error instanceof HistoryConflictError) throw error;
        throw new HistoryStoreError();
      }
    },
    async remove(userId: string, input: unknown): Promise<HistorySnapshot> {
      const { generation, id } = parseHistoryDelete(input);
      if (id === undefined) throw new HistoryInputError();
      try {
        const owner = userDocumentId(userId);
        await repository.update(owner, { kind: "remove", generation, id });
        return { ...snapshot(sanitizeState(await repository.read(owner), now())), deletedIds: [id] };
      } catch (error) {
        if (error instanceof HistoryConflictError) throw error;
        throw new HistoryStoreError();
      }
    },
    async clear(userId: string, input: unknown): Promise<HistorySnapshot> {
      const generation = parseHistoryClear(input);
      try {
        const owner = userDocumentId(userId);
        try {
          await repository.update(owner, { kind: "clear", generation, clearedAt: now() });
        } catch (error) {
          // A prior clear can have committed before bounded physical deletion
          // failed. Retrying still finishes that deletion before returning 409.
          if (error instanceof HistoryConflictError) await repository.cleanup(owner);
          throw error;
        }
        await repository.cleanup(owner);
        return snapshot(sanitizeState(await repository.read(owner), now()));
      } catch (error) {
        if (error instanceof HistoryConflictError) throw error;
        throw new HistoryStoreError();
      }
    },
  };
}

function readMetadata(raw: unknown): Metadata {
  if (raw === undefined) return { version: 1, generation: 0, clearedAt: null, revision: 0, cleanupPending: false };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new HistoryStoreError();
  const data = raw as Metadata;
  if (data.version !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || typeof data.cleanupPending !== "boolean") throw new HistoryStoreError();
  sanitizeState({ generation: data.generation, clearedAt: data.clearedAt, history: [] });
  return data;
}

export function createFirestoreHistoryRepository(db: Firestore): HistoryRepository {
  const repository: HistoryRepository = {
    async read(documentId) {
      const ref = db.collection(COLLECTION).doc(documentId);
      const result = await db.runTransaction(async transaction => {
        const metadata = readMetadata((await transaction.get(ref)).data());
        const records = await transaction.get(ref.collection("generations").doc(String(metadata.generation)).collection("debates").orderBy("createdAt", "desc").limit(HISTORY_LIMIT));
        return { state: { generation: metadata.generation, clearedAt: metadata.clearedAt, history: records.docs.map(doc => parseHistoryDebate(doc.data())) }, cleanupPending: metadata.cleanupPending };
      }, { readOnly: true });
      if (result.cleanupPending) {
        await repository.cleanup(documentId);
        return repository.read(documentId);
      }
      return result.state;
    },
    async update(documentId, change) {
      const ref = db.collection(COLLECTION).doc(documentId);
      // Debate IDs are immutable. Keep deletion markers across history generations
      // so old caches cannot restore these records even after a full clear.
      const tombstones = ref.collection("deletedDebates");
      const tombstone = (id: string) => tombstones.doc(createHash("sha256").update(id).digest("hex"));
      return db.runTransaction(async transaction => {
        const metadata = readMetadata((await transaction.get(ref)).data());
        if (metadata.generation !== change.generation) throw new HistoryConflictError();
        const generationRef = ref.collection("generations").doc(String(metadata.generation));
        const debates = generationRef.collection("debates");
        let next = metadata;
        let deletedIds: string[] = [];
        if (change.kind === "append") {
          const existing = (await transaction.get(debates.orderBy("createdAt", "desc").limit(HISTORY_LIMIT))).docs.map(doc => parseHistoryDebate(doc.data()));
          const incomingIds = [...new Set(change.history.map(debate => debate.id))];
          if (incomingIds.length) {
            const markers = await transaction.getAll(...incomingIds.map(tombstone));
            deletedIds = incomingIds.filter((_, index) => markers[index].exists);
          }
          const blocked = new Set(deletedIds);
          const existingIds = new Set(existing.map(debate => debate.id));
          const history = mergeHistory(existing, change.history.filter(debate => !blocked.has(debate.id)), metadata.clearedAt);
          for (const debate of history) {
            if (!existingIds.has(debate.id)) transaction.create(debates.doc(debate.id), debate);
          }
          if (history.length) transaction.set(generationRef, { version: 1 });
        } else if (change.kind === "remove") {
          transaction.set(tombstone(change.id), { version: 1 });
          transaction.delete(debates.doc(change.id));
        } else {
          if (metadata.generation >= Number.MAX_SAFE_INTEGER - 1) throw new HistoryStoreError();
          next = { ...metadata, generation: metadata.generation + 1, clearedAt: Math.max(change.clearedAt, (metadata.clearedAt ?? -1) + 1), cleanupPending: true };
        }
        // Touching one metadata document serializes mutations from separate devices.
        transaction.set(ref, { ...next, revision: metadata.revision + 1 } satisfies Metadata);
        return deletedIds;
      });
    },
    async cleanup(documentId) {
      const ref = db.collection(COLLECTION).doc(documentId);
      const current = readMetadata((await ref.get()).data());
      const generations = await ref.collection("generations").get();
      for (const generation of generations.docs) {
        const generationNumber = Number(generation.id);
        if (!Number.isSafeInteger(generationNumber) || generationNumber > current.generation) continue;
        const old = generationNumber < current.generation;
        // Small delete batches also remain below Firestore's transaction/request
        // size limits when each debate approaches the document size cap.
        while (true) {
          const records = await generation.ref.collection("debates").orderBy("createdAt", "desc").offset(old ? 0 : HISTORY_LIMIT).limit(5).get();
          if (records.empty) break;
          const batch = db.batch();
          for (const debate of records.docs) batch.delete(debate.ref);
          await batch.commit();
        }
        if (old) await generation.ref.delete();
      }
      if (current.cleanupPending) await db.runTransaction(async transaction => {
        const latest = readMetadata((await transaction.get(ref)).data());
        if (latest.generation === current.generation && latest.cleanupPending) transaction.update(ref, { cleanupPending: false });
      });
    },
  };
  return repository;
}

function configuredStore() {
  if (!firebaseAdminConfigured()) {
    if (firebaseAdminConfigurationPresent()) throw new HistoryStoreError();
    return null;
  }
  return createHistoryStore(createFirestoreHistoryRepository(historyFirestore()));
}

export async function getHistory(userId: string): Promise<HistorySnapshot> {
  try { return await configuredStore()?.get(userId) ?? snapshot(emptyState(), false); }
  catch { throw new HistoryStoreError(); }
}

export async function appendHistory(userId: string, input: unknown): Promise<HistorySnapshot> {
  const store = configuredStore();
  if (!store) throw new HistoryStoreError();
  return store.append(userId, input);
}

export async function clearHistory(userId: string, input: unknown): Promise<HistorySnapshot> {
  const store = configuredStore();
  if (!store) throw new HistoryStoreError();
  return store.clear(userId, input);
}

export async function removeHistoryDebate(userId: string, input: unknown): Promise<HistorySnapshot> {
  const store = configuredStore();
  if (!store) throw new HistoryStoreError();
  return store.remove(userId, input);
}
