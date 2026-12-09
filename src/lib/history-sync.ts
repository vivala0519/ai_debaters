import { HISTORY_LIMIT, mergeHistory, parseHistoryDebate, parseHistoryDelete, parseHistoryGeneration, validSavedResearch, type HistorySnapshot, type SavedDebate } from "./history";

export type HistorySyncState = {
  history: SavedDebate[];
  enabled: boolean | null;
  syncing: boolean;
  clearing: boolean;
  deletingId: string | null;
  error: string | null;
};

export type HistorySyncMetadata = {
  // Legacy arrays have not observed any server generation yet.
  generation: number | null;
  knownIds: string[];
};

type Dependencies = {
  read: () => SavedDebate[];
  readMetadata?: () => HistorySyncMetadata;
  write: (history: SavedDebate[], metadata?: HistorySyncMetadata) => void;
  request: (init?: RequestInit) => Promise<Response>;
};

class SyncError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

const emptyMetadata = (): HistorySyncMetadata => ({ generation: null, knownIds: [] });
function validMetadata(value: HistorySyncMetadata | undefined): HistorySyncMetadata {
  if (!value || !(value.generation === null || Number.isSafeInteger(value.generation) && value.generation >= 0)
    || !Array.isArray(value.knownIds) || value.knownIds.length > 30 || !value.knownIds.every(id => typeof id === "string")) return emptyMetadata();
  return { generation: value.generation, knownIds: [...new Set(value.knownIds)] };
}

function validLocalHistory(history: SavedDebate[]): SavedDebate[] {
  return history.flatMap(value => {
    // Preserve older, long browser records even if they exceed cloud limits.
    // Explicitly project the record fields so credentials/settings never travel.
    if (!value || typeof value.id !== "string" || typeof value.topic !== "string" || typeof value.position !== "string"
      || !["demo", "live"].includes(value.mode) || !["complete", "stopped", "error"].includes(value.status)
      || typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) || !Array.isArray(value.messages)
      || !value.messages.every(message => message && typeof message.id === "string" && ["gpt", "claude", "gemini"].includes(message.providerId)
        && [1, 2, 3].includes(message.round) && typeof message.content === "string" && ["complete", "error"].includes(message.status)
        && (message.error === undefined || typeof message.error === "string"))) return [];
    const research = value.mode === "live" ? validSavedResearch(value.research) : undefined;
    return [{ id: value.id, topic: value.topic, position: value.position, mode: value.mode, createdAt: value.createdAt, status: value.status,
      messages: value.messages.map(message => ({ id: message.id, providerId: message.providerId, round: message.round, content: message.content, status: message.status,
        ...(message.error !== undefined ? { error: message.error } : {}) })),
      ...(research ? { research } : {}) }];
  });
}

async function responseSnapshot(response: Response): Promise<HistorySnapshot> {
  const data = await response.json();
  if (!response.ok) throw new SyncError(typeof data.error === "string" ? data.error : "기록을 동기화하지 못했습니다.", response.status);
  if (typeof data.enabled !== "boolean" || !Array.isArray(data.history) || data.history.length > 30
    || !(data.clearedAt === null || typeof data.clearedAt === "number" && Number.isFinite(data.clearedAt) && data.clearedAt >= 0)) throw new SyncError("기록 응답을 확인하지 못했습니다.");
  const generation = parseHistoryGeneration(data.generation);
  if (data.deletedIds !== undefined && (!Array.isArray(data.deletedIds) || data.deletedIds.length > HISTORY_LIMIT
    || !data.deletedIds.every((id: unknown) => typeof id === "string"))) throw new SyncError("기록 응답을 확인하지 못했습니다.");
  return {
    enabled: data.enabled,
    history: data.history.map((value: unknown) => parseHistoryDebate(value)),
    generation,
    clearedAt: data.clearedAt,
    ...(data.researchSupported === true ? { researchSupported: true } : {}),
    ...(data.deletedIds !== undefined ? { deletedIds: data.deletedIds } : {}),
  };
}

// Keep every upload below the API limit even when old local debates are long.
function uploadBatches(history: SavedDebate[]): SavedDebate[][] {
  const batches: SavedDebate[][] = [];
  let current: SavedDebate[] = [], size = 0;
  for (const debate of history) {
    const bytes = new TextEncoder().encode(JSON.stringify(debate)).byteLength;
    if (current.length && size + bytes > 3_500_000) { batches.push(current); current = []; size = 0; }
    current.push(debate); size += bytes;
  }
  if (current.length) batches.push(current);
  return batches;
}

export function createHistorySync(dependencies: Dependencies) {
  let initial: SavedDebate[] = [];
  let metadata = emptyMetadata();
  try { initial = validLocalHistory(dependencies.read()); } catch { /* The cloud can still restore history. */ }
  try { metadata = validMetadata(dependencies.readMetadata?.()); } catch { /* Legacy caches have no acknowledgements. */ }
  let state: HistorySyncState = { history: mergeHistory([], initial), enabled: null, syncing: false, clearing: false, deletingId: null, error: null };
  const listeners = new Set<(state: HistorySyncState) => void>();
  let queue = Promise.resolve();
  let disposed = false;
  let cacheError: string | null = null;

  function update(patch: Partial<HistorySyncState>) {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  }
  function remember(history: SavedDebate[], nextMetadata = metadata) {
    const ids = new Set(history.map(debate => debate.id));
    metadata = { generation: nextMetadata.generation, knownIds: nextMetadata.knownIds.filter(id => ids.has(id)).slice(0, 30) };
    update({ history });
    try { dependencies.write(history, { ...metadata, knownIds: [...metadata.knownIds] }); cacheError = null; }
    catch {
      cacheError = "브라우저에 기록을 보관하지 못했습니다. 동기화 상태를 확인하고 필요하면 내보내기를 이용해주세요.";
      update({ error: cacheError });
    }
  }
  function readCachedHistory(preferDisk = false): { history: SavedDebate[]; metadata: HistorySyncMetadata } {
    let disk: SavedDebate[];
    let diskMetadata: HistorySyncMetadata;
    try {
      disk = validLocalHistory(dependencies.read());
      diskMetadata = validMetadata(dependencies.readMetadata?.());
    } catch { return { history: state.history, metadata }; }
    let memory = state.history;
    let nextMetadata = metadata;
    if (diskMetadata.generation !== null && (metadata.generation === null || diskMetadata.generation > metadata.generation)) {
      // Another tab already observed a clear. Its newer generation invalidates
      // our acknowledged records even when the device clock was ahead.
      const removed = new Set(metadata.knownIds);
      memory = memory.filter(debate => !removed.has(debate.id));
      nextMetadata = diskMetadata;
    } else if (metadata.generation !== null && diskMetadata.generation !== null && diskMetadata.generation < metadata.generation) {
      const removed = new Set(diskMetadata.knownIds);
      disk = disk.filter(debate => !removed.has(debate.id));
    } else if (metadata.generation === diskMetadata.generation) {
      nextMetadata = { generation: metadata.generation, knownIds: [...new Set([...metadata.knownIds, ...diskMetadata.knownIds])] };
    }
    return { history: preferDisk && !cacheError ? disk : mergeHistory(memory, disk), metadata: nextMetadata };
  }
  function applySnapshot(snapshot: HistorySnapshot, beforeRequest?: HistorySyncMetadata) {
    const cached = readCachedHistory(!snapshot.enabled);
    if (!snapshot.enabled) { remember(cached.history, cached.metadata); return cached.history; }
    if (cached.metadata.generation !== null && snapshot.generation < cached.metadata.generation) throw new SyncError("최신 기록을 다시 확인하고 있습니다.", 409);
    const advanced = cached.metadata.generation !== null && snapshot.generation > cached.metadata.generation;
    const deleted = new Set(snapshot.deletedIds);
    if (advanced) for (const id of cached.metadata.knownIds) deleted.add(id);
    if (beforeRequest?.generation === snapshot.generation) {
      // Only infer removals for IDs already acknowledged before this GET. A
      // different tab may have acknowledged newer IDs while it was in flight.
      const remoteIds = new Set(snapshot.history.map(debate => debate.id));
      for (const id of beforeRequest.knownIds) if (!remoteIds.has(id)) deleted.add(id);
    }
    const merged = mergeHistory(snapshot.history.filter(debate => !snapshot.deletedIds?.includes(debate.id)),
      cached.history.filter(debate => !deleted.has(debate.id)), snapshot.clearedAt);
    const acknowledged = cached.metadata.generation === snapshot.generation ? cached.metadata.knownIds : [];
    remember(merged, { generation: snapshot.generation, knownIds: [...new Set([...acknowledged, ...snapshot.history.map(debate => debate.id)])] });
    return merged;
  }
  function ensureActive() { if (disposed) throw new SyncError("기록 동기화가 종료되었습니다."); }
  const get = async () => {
    const snapshot = await responseSnapshot(await dependencies.request({ cache: "no-store" }));
    ensureActive();
    return snapshot;
  };
  const send = async (method: "POST" | "DELETE", body: unknown) => {
    const snapshot = await responseSnapshot(await dependencies.request({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" }));
    ensureActive();
    return snapshot;
  };
  function enqueue(operation: () => Promise<void>) {
    const work = queue.then(async () => {
      if (disposed) return;
      update({ syncing: true, error: cacheError });
      try { await operation(); }
      catch (error) {
        if (!disposed) update({ error: error instanceof SyncError ? error.message : "기록을 동기화하지 못했습니다. 기기의 기록은 유지되며 연결 후 다시 시도합니다." });
        throw error;
      } finally { update({ syncing: false, ...(cacheError && !state.error ? { error: cacheError } : {}) }); }
    });
    queue = work.catch(() => {});
    return work;
  }

  async function synchronize() {
    // A clear on another device can race an upload; refetch once using its marker.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const beforeRequest = readCachedHistory().metadata;
        let snapshot = await get();
        update({ enabled: snapshot.enabled });
        const merged = applySnapshot(snapshot, beforeRequest);
        if (!snapshot.enabled) return;
        const known = new Set(snapshot.history.map(debate => debate.id));
        let localOnly = false;
        let unsupportedResearch = false;
        const incoming = merged.filter(debate => !known.has(debate.id)).flatMap(debate => {
          if (debate.research?.length && !snapshot.researchSupported) {
            unsupportedResearch = true;
            return [];
          }
          try { return [parseHistoryDebate(debate)]; }
          catch { localOnly = true; return []; }
        });
        for (const batch of uploadBatches(incoming)) {
          snapshot = await send("POST", { history: batch, generation: snapshot.generation });
          // Persist each successful batch before the next upload can race a clear.
          applySnapshot(snapshot);
        }
        if (unsupportedResearch) update({ error: "제품 조사 기록을 이 기기에 보관했습니다. 서버가 조사 기록 동기화를 지원하면 자동으로 올립니다." });
        else if (localOnly) update({ error: "일부 기록은 크기나 형식 제한으로 이 기기에만 보관합니다. 해당 기록은 내보내기로 보관할 수 있습니다." });
        return;
      } catch (error) {
        if (!(error instanceof SyncError) || error.status !== 409 || attempt > 0) throw error;
      }
    }
  }

  return {
    getState: () => state,
    subscribe(listener: (value: HistorySyncState) => void) { listeners.add(listener); listener(state); return () => { listeners.delete(listener); }; },
    refresh: () => enqueue(synchronize),
    save(debate: SavedDebate) {
      if (disposed) return Promise.reject(new SyncError("기록 동기화가 종료되었습니다."));
      if (state.clearing) return Promise.reject(new SyncError("기록 삭제가 끝난 뒤 토론을 저장해주세요."));
      const validated = validLocalHistory([debate])[0];
      if (!validated) return Promise.reject(new SyncError("토론 기록 형식을 확인하지 못했습니다."));
      const cached = readCachedHistory(state.enabled === false);
      remember(mergeHistory([validated], cached.history), cached.metadata);
      return enqueue(synchronize);
    },
    remove(id: string) {
      if (disposed) return Promise.reject(new SyncError("기록 동기화가 종료되었습니다."));
      if (state.clearing || state.deletingId !== null) return Promise.reject(new SyncError("기록 삭제가 진행 중입니다."));
      update({ deletingId: id });
      const operation = enqueue(async () => {
        let localOnly = state.enabled === false;
        if (!localOnly) {
          try { parseHistoryDelete({ id, generation: 0 }); }
          catch { localOnly = true; } // A legacy ID cannot have been uploaded.
        }
        if (!localOnly) {
          let snapshot = await get();
          update({ enabled: snapshot.enabled });
          if (snapshot.enabled) {
            try { snapshot = await send("DELETE", { id, generation: snapshot.generation }); }
            catch (error) {
              if (!(error instanceof SyncError) || error.status !== 409) throw error;
              const fresh = await get();
              if (!fresh.enabled) throw error;
              snapshot = await send("DELETE", { id, generation: fresh.generation });
            }
            if (!snapshot.enabled || !snapshot.deletedIds?.includes(id)) throw new SyncError("서버에서 기록 삭제를 확인하지 못했습니다.");
            applySnapshot(snapshot);
            return;
          }
        }
        const cached = readCachedHistory(true);
        remember(cached.history.filter(debate => debate.id !== id), cached.metadata);
        if (cacheError) throw new SyncError(cacheError);
      });
      return operation.finally(() => update({ deletingId: null }));
    },
    clear() {
      if (state.clearing) return queue;
      if (state.deletingId !== null) return Promise.reject(new SyncError("기록 삭제가 진행 중입니다."));
      update({ clearing: true });
      const operation = enqueue(async () => {
        if (state.enabled === false) { remember([], { generation: metadata.generation, knownIds: [] }); return; }
        const snapshot = await get();
        update({ enabled: snapshot.enabled });
        if (snapshot.enabled) {
          try {
            const cleared = await send("DELETE", { generation: snapshot.generation });
            remember([], { generation: cleared.generation, knownIds: [] });
            return;
          }
          catch (error) {
            if (error instanceof SyncError && error.status === 409) {
              const fresh = await get();
              applySnapshot(fresh);
              throw new SyncError("다른 기기에서 기록이 변경되었습니다. 목록을 확인한 뒤 다시 삭제해주세요.");
            }
            throw error;
          }
        }
        remember([], { generation: metadata.generation, knownIds: [] });
      });
      return operation.finally(() => update({ clearing: false }));
    },
    dispose() { disposed = true; listeners.clear(); },
  };
}

export type HistorySync = ReturnType<typeof createHistorySync>;
