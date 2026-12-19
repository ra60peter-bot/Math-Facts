import { accessRequest } from "./access-client";
import type { CloudSession } from "./cloud-progress";
import { sessionsPerPage, type SessionPage } from "./session-pages";

// This cache is disposable. Unsent practice belongs to the independent upload
// queue. No code here can upload a cached session or recreate deleted history.
const storeName = "history";
type Manifest = { ids: string[]; revision: number };
type Snapshot = { manifest?: Manifest; sessions: Map<string, CloudSession> };
const incomplete = () => new Error("Complete practice history is unavailable. Reconnect and try again.");

async function openCache(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return null;
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("auto-math-facts-history", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = request.onblocked = () => reject(incomplete());
  }).catch(() => null);
}

// A string key identifies the manifest. Compound keys identify immutable
// sessions, so adding a single new round never rewrites older attempts.
function snapshot(db: IDBDatabase, studentId: string): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const manifest = store.get(studentId);
    const records = store.getAll(IDBKeyRange.bound([studentId, ""], [studentId, []]));
    tx.oncomplete = () => resolve({
      manifest: manifest.result,
      sessions: new Map((records.result as CloudSession[]).map(session => [session.id, session])),
    });
    tx.onabort = () => reject(incomplete());
  });
}

function update(db: IDBDatabase, studentId: string, edit: (store: IDBObjectStore, manifest?: Manifest) => boolean): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const read = store.get(studentId);
    let current = false;
    read.onsuccess = () => { current = edit(store, read.result); };
    tx.oncomplete = () => resolve(current);
    tx.onabort = () => reject(incomplete());
  });
}

export async function forgetHistorySession(studentId: string, id: string): Promise<void> {
  const db = await openCache();
  if (!db) return;
  try {
    await update(db, studentId, (store, manifest) => {
      store.delete([studentId, id]);
      if (manifest) store.put({ ids: manifest.ids.filter(key => key !== id), revision: manifest.revision + 1 }, studentId);
      return true;
    });
  } finally { db.close(); }
}

function ordered(ids: string[], sessions: Map<string, CloudSession>) {
  return ids.map(id => {
    const session = sessions.get(id);
    if (!session || !Array.isArray(session.attempts)) throw incomplete();
    return session;
  });
}

function checkRevision(db: IDBDatabase, studentId: string, expected: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const read = tx.objectStore(storeName).get(studentId);
    tx.oncomplete = () => read.result?.revision === expected ? resolve() : reject(incomplete());
    tx.onabort = () => reject(incomplete());
  });
}

export async function loadPracticeHistory(studentId: string, signal?: AbortSignal): Promise<CloudSession[]> {
  signal?.throwIfAborted();
  const db = await openCache();
  const path = `/api/progress?studentId=${encodeURIComponent(studentId)}`;
  try {
    const cache = db ? await snapshot(db, studentId).catch(() => null) : null;
    signal?.throwIfAborted();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (!cache?.manifest) throw incomplete();
      return ordered(cache.manifest.ids, cache.sessions);
    }

    // Network/authentication failures must never silently fall back to an old
    // ranking. Online, only the server's current manifest defines membership.
    const { ids }: { ids: string[] } = await accessRequest(`${path}&manifest=1`, { signal });
    signal?.throwIfAborted();
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) throw incomplete();
    const wanted = new Set(ids);
    const sessions = cache?.sessions ?? new Map<string, CloudSession>();
    const missing = ids.filter(id => !sessions.has(id));
    const cold = missing.length === ids.length;
    let revision = cache?.manifest?.revision ?? 0;
    let writable = !!db && !!cache;
    async function save(edit: (store: IDBObjectStore) => void) {
      if (!db || !writable) return;
      const current = await update(db, studentId, (store, manifest) => {
        // A concurrent deletion or newer manifest supersedes this load.
        if ((manifest?.revision ?? 0) !== revision) return false;
        edit(store);
        return true;
      }).catch(() => { writable = false; return true; });
      if (!current) throw incomplete();
    }
    if (!cache?.manifest || cache.manifest.ids.length !== ids.length || ids.some((id, i) => id !== cache.manifest?.ids[i])) {
      // Remove deleted records before requesting new ones. A failed page then
      // leaves an incomplete manifest, never a usable but incomplete ranking.
      await save(store => {
        for (const id of sessions.keys()) if (!wanted.has(id)) store.delete([studentId, id]);
        store.put({ ids, revision: revision + 1 }, studentId);
      });
      revision++;
    }
    let cursor: string | null = null;
    for (let start = 0; start < missing.length; start += sessionsPerPage) {
      signal?.throwIfAborted();
      const batch = missing.slice(start, start + sessionsPerPage);
      const query: string = cold ? (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "") : `&ids=${encodeURIComponent(batch.join(","))}`;
      const page: SessionPage = await accessRequest(`${path}&history=1${query}`, { signal });
      signal?.throwIfAborted();
      if (!Array.isArray(page.sessions) || page.sessions.length !== batch.length ||
        page.sessions.some((session, i) => session.id !== batch[i] || !Array.isArray(session.attempts))) throw incomplete();
      cursor = page.nextCursor;
      if (cold && Boolean(cursor) !== (start + batch.length < missing.length)) throw incomplete();
      for (const session of page.sessions) sessions.set(session.id, session);
      await save(store => { for (const session of page.sessions) store.put(session, [studentId, session.id]); });
    }
    // A fully cached read performed no conditional page write. Detect a
    // locally deleted session while its older manifest was still in flight.
    if (db && writable && missing.length === 0) await checkRevision(db, studentId, revision);
    signal?.throwIfAborted();
    return ordered(ids, sessions);
  } finally { db?.close(); }
}
