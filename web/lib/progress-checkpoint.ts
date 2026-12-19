import type { AutomaticProgress } from "./automaticity";
import type { CloudSession, CloudProgress } from "./cloud-progress";
import { compactProgress } from "./compact-progress";

export type Checkpoint = {
  automaticity: AutomaticProgress;
  states: CloudProgress["states"];
  pending: CloudSession[];
  base: number | null;
  dirty: boolean;
};

export function assertLearner(studentId: string, progress: CloudProgress) {
  const snapshot = progress.automaticity;
  if (!studentId || (progress.automaticity && (progress.automaticity.learnerId !== studentId ||
      progress.automaticity.version !== 1 || progress.automaticity.events?.some(e => e.learnerId !== studentId))) ||
      snapshot?.displacedEvents?.some(e => e.learnerId !== studentId) ||
      Object.values(snapshot?.facts ?? {}).some(f => f.latest && f.latest.learnerId !== studentId) ||
      Object.values(snapshot?.archive?.byFact ?? {}).some(f => f.latest && f.latest.learnerId !== studentId) ||
      progress.sessions.some(s => s.attempts.some(a => a.audit && (
        (a.audit.learnerId && a.audit.learnerId !== studentId) ||
        (a.audit.sessionId && a.audit.sessionId !== s.id) ||
        (a.audit.id && a.audit.id !== a.id))))) {
    throw new Error("Progress belongs to a different student.");
  }
}

export function distinctSessions(local: CloudSession[], cloud: CloudSession[]) {
  return [...new Map([...local, ...cloud].map(s => [s.id, s])).values()]
    .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
}

export function uniqueAttempts(local: CloudSession, saved: CloudSession) {
  const known = new Map(saved.attempts.map(a => [a.id, a]));
  return local.attempts.filter(a => {
    const same = known.get(a.id);
    return !same || same.fact !== a.fact || same.responseMs !== a.responseMs ||
      same.answerCorrect !== a.answerCorrect || (same.heard || "") !== (a.heard || "") ||
      Date.parse(same.at) !== Date.parse(a.at) || same.audit?.result !== a.audit?.result ||
      Boolean(same.audit?.disputed) !== Boolean(a.audit?.disputed);
  });
}

// Two devices may have continued the same unfinished round. Retain only the
// differing answers in a separate round, with new IDs persisted before retry.
export function splitDivergedRound(local: CloudSession, saved: CloudSession): CloudSession | null {
  const attempts = uniqueAttempts(local, saved);
  if (!attempts.length) return null;
  const sessionId = crypto.randomUUID();
  return { ...local, id: sessionId, attempts: attempts.map(a => {
    const id = crypto.randomUUID();
    return { ...a, id, audit: a.audit ? { ...a.audit, id, sessionId } : undefined };
  }) };
}

// Database revisions are compared on the server. Device clocks never decide
// whether a completed session deserves delivery. Facts and totals that did
// not change stay on the server instead of traveling with every checkpoint.
export function checkpointPatch(current: AutomaticProgress, base: AutomaticProgress | null) {
  const { facts, archive, ...rest } = current;
  const changes = Object.fromEntries(Object.entries(facts).filter(([key, value]) =>
    !base || (base.facts[key] !== value && JSON.stringify(value) !== JSON.stringify(base.facts[key]))));
  const includeArchive = archive && archive !== base?.archive && JSON.stringify(archive) !== JSON.stringify(base?.archive);
  return { ...rest, facts: changes, ...(includeArchive ? { archive } : {}) };
}

export function applyCheckpointPatch(base: AutomaticProgress | null, patch: AutomaticProgress) {
  return compactProgress({ ...base, ...patch, facts: { ...base?.facts, ...patch.facts } });
}

const storeName = "students";
const fallbackKey = (id: string) => "math-facts-checkpoint:" + id;
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("auto-math-facts-progress", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error("Browser storage is unavailable."));
  });
}
function readFallback(id: string): Checkpoint | undefined {
  const text = localStorage.getItem(fallbackKey(id));
  return text ? JSON.parse(text) : undefined;
}
function verify(id: string, checkpoint: Checkpoint) {
  assertLearner(id, { ...checkpoint, sessions: checkpoint.pending });
  return checkpoint;
}

export async function readCheckpoint(id: string): Promise<Checkpoint | undefined> {
  let backup: Checkpoint | undefined;
  try { backup = readFallback(id); } catch { /* IndexedDB may still be usable. */ }
  const db = await openDatabase().catch(() => null);
  if (!db) return backup && verify(id, backup);
  try {
    const saved = await new Promise<Checkpoint | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const record = store.get(id);
      const sessions = store.getAll(IDBKeyRange.bound([id, ""], [id, []]));
      tx.oncomplete = () => resolve(record.result && { ...record.result, pending: sessions.result });
      tx.onabort = () => reject(new Error("Could not read saved practice. Retry before practicing."));
    });
    if (!backup) return saved && verify(id, saved);
    if (!saved) return verify(id, backup);
    return verify(id, { ...(backup.automaticity.revision >= saved.automaticity.revision ? backup : saved),
      pending: distinctSessions(backup.pending, saved.pending) });
  } finally { db.close(); }
}

// A checkpoint and newly finished rounds are committed together. Acknowledging
// one upload can only remove the IDs in that upload, even across tabs.
export async function persistCheckpoint(id: string, value: Checkpoint, acknowledged: string[] = [], additions?: CloudSession[]) {
  const { pending, ...record } = verify(id, value);
  const db = await openDatabase().catch(() => null);
  try {
    if (!db) throw new Error("No IndexedDB");
    // Normally only the newly completed round needs writing. When migrating
    // back from the fallback, commit the entire outbox before clearing it.
    let migrate = false;
    try { migrate = localStorage.getItem(fallbackKey(id)) !== null; } catch { /* IndexedDB is primary. */ }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      store.put(record, id);
      for (const session of migrate ? pending : additions ?? pending) store.put(session, [id, session.id]);
      for (const sessionId of acknowledged) store.delete([id, sessionId]);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("Could not save practice on this device."));
    });
    try { localStorage.removeItem(fallbackKey(id)); } catch { /* Primary copy succeeded. */ }
    return true;
  } catch {
    try { localStorage.setItem(fallbackKey(id), JSON.stringify(value)); return true; }
    catch { return false; } // Cloud delivery still runs when local storage is full.
  } finally { db?.close(); }
}
