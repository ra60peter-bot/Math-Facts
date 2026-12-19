import { accessRequest, getAccessToken } from "./access-client";
import { createAutomaticProgress, type AutomaticProgress } from "./automaticity";
import { makeCards } from "./cards";
import { mergePendingSessions, queueProgressWrite, type CloudProgress, type CloudSession } from "./cloud-progress";
import { compactProgress } from "./compact-progress";
import { assertLearner, checkpointPatch, distinctSessions, persistCheckpoint, readCheckpoint, splitDivergedRound, type Checkpoint } from "./progress-checkpoint";
import { reconcileProgress } from "./reconcile-progress";

const deck = [...makeCards("add"), ...makeCards("sub"), ...makeCards("mul")];
const pendingMessage = "Saved on this device. Waiting to sync.";
const unavailable = "Could not save on this device. Stay on this page and reconnect to sync.";
const empty = (id: string, state: CloudProgress) =>
  createAutomaticProgress(id, deck, state.states, Intl.DateTimeFormat().resolvedOptions().timeZone);

export function restoreCheckpoint(id: string, current: Checkpoint | undefined, legacy: CloudProgress, cloud?: CloudProgress): Checkpoint {
  if (cloud) assertLearner(id, cloud);
  // A legacy cache from an interrupted student switch must never be uploaded
  // to the selected learner. Leave it intact for recovery.
  assertLearner(id, legacy);
  const pending = distinctSessions(mergePendingSessions(id, legacy.sessions, []), current?.pending ?? []);
  const legacyRound = legacy.automaticity?.session;
  const hasLegacyRound = Boolean(legacyRound && legacyRound.status !== "ended");
  const local = current && hasLegacyRound && legacy.automaticity
    ? reconcileProgress(current.automaticity, legacy.automaticity, pending)
    : current?.automaticity ?? legacy.automaticity;
  if (current) assertLearner(id, { ...current, sessions: pending });
  const remote = cloud?.automaticity;
  const dirty = Boolean(pending.length || hasLegacyRound || (current ? current.dirty :
    local && (!remote || (local.session && local.session.status !== "ended"))));
  const states = { ...cloud?.states };
  for (const [key, state] of Object.entries(current?.states ?? legacy.states)) {
    if (!states[key] || (dirty && (state.lastSeenAt ?? "") > (states[key].lastSeenAt ?? ""))) states[key] = state;
  }
  const uncovered = pending.some(s => !(local?.session?.id === s.id && local.session.status === "ended") &&
    !local?.archive?.sessionIds?.includes(s.id));
  const auto = remote && dirty && (current?.base !== remote.revision || uncovered || hasLegacyRound)
    ? reconcileProgress(remote, local ?? remote, pending)
    : uncovered ? reconcileProgress(local ?? empty(id, { states, sessions: [] }), local ?? empty(id, { states, sessions: [] }), pending)
    : (dirty ? local : remote) ?? remote ?? local ?? empty(id, { states, sessions: [] });
  return { automaticity: compactProgress(auto), states, pending, dirty,
    base: cloud ? remote?.revision ?? null : current?.base ?? null };
}

type Notify = (message: string, snapshot?: AutomaticProgress) => void;
type Remote = { automaticity: AutomaticProgress | null; states: CloudProgress["states"] };
function changedStates(current: CloudProgress["states"], remote: CloudProgress["states"]) {
  return Object.fromEntries(Object.entries(current).filter(([id, state]) =>
    !remote[id] || ((state.lastSeenAt ?? "") >= (remote[id].lastSeenAt ?? "") &&
      JSON.stringify(state) !== JSON.stringify(remote[id]))));
}

// One instance per mounted learner. Device checkpoints never wait behind
// network I/O. Only confirmed, immutable session IDs can leave the outbox.
export class PracticeSync {
  private checkpoint!: Checkpoint;
  private remote: Remote | null = null;
  private storage = Promise.resolve(true);
  private durable = false;
  private sequence = 0;
  private sending = false;
  private requested = false;
  private rebased = false;
  private readonly token = getAccessToken();
  private readonly url: string;
  constructor(readonly id: string, private notify: Notify) {
    this.url = "/api/progress?studentId=" + encodeURIComponent(id) + "&snapshot=1";
  }
  get pending() { return this.checkpoint?.pending ?? []; }

  private async fetchSnapshot(): Promise<CloudProgress> {
    const cloud = await accessRequest(this.url, { headers: { "X-Math-Access": this.token }, signal: AbortSignal.timeout(15000) });
    if (!cloud || !Array.isArray(cloud.sessions) || !cloud.states) throw new Error("Could not load student progress.");
    assertLearner(this.id, cloud);
    return cloud;
  }
  async open(legacy: CloudProgress) {
    const current = await readCheckpoint(this.id);
    const cloud = navigator.onLine ? await this.fetchSnapshot() : undefined;
    if (!cloud && !current && !legacy.automaticity) throw new Error("Connect to load this student’s progress before practicing.");
    this.remote = cloud ? { automaticity: cloud.automaticity ?? null, states: cloud.states } : null;
    this.checkpoint = restoreCheckpoint(this.id, current, legacy, cloud);
    this.durable = await this.store();
    if (this.durable && (legacy.automaticity || legacy.sessions.length)) {
      // Migrate once after durable commit. Never treat this cache as a second outbox.
      try {
        const key = "math-facts-web-local-progress:" + this.id;
        const stored = localStorage.getItem(key);
        const other = stored && JSON.parse(stored);
        if (other && other.automaticity?.revision === legacy.automaticity?.revision &&
            other.automaticity?.session?.id === legacy.automaticity?.session?.id &&
            other.sessions?.every((s: CloudSession) => legacy.sessions.some(item => item.id === s.id))) {
          localStorage.removeItem(key);
        }
      } catch { /* readCheckpoint is authoritative. */ }
    }
    if (this.checkpoint.dirty) this.notify(this.durable ? pendingMessage : unavailable);
    return this.checkpoint;
  }
  private store(acknowledged: string[] = [], additions?: CloudSession[]) {
    const snapshot = this.checkpoint;
    this.storage = this.storage.then(ok =>
      persistCheckpoint(this.id, snapshot, acknowledged, ok ? additions : undefined)).catch(() => false);
    return this.storage;
  }

  save(automaticity: AutomaticProgress, states: CloudProgress["states"], completed?: CloudSession) {
    if (!this.checkpoint || automaticity.learnerId !== this.id) return;
    const pending = completed ? distinctSessions([completed], this.pending) : this.pending;
    const auto = this.rebased && this.remote?.automaticity
      ? reconcileProgress(this.remote.automaticity, automaticity, pending) : automaticity;
    this.checkpoint = { ...this.checkpoint, states, automaticity: auto, dirty: true, pending };
    const seq = ++this.sequence;
    void this.store([], completed ? [completed] : []).then(ok => {
      if (seq !== this.sequence) return;
      this.durable = ok;
      if (!ok || !navigator.onLine) this.notify(ok ? pendingMessage : unavailable);
      if (!ok && navigator.onLine) this.sync();
    });
    const round = auto.session;
    // Resume checkpoints are immediate on-device, batched in the cloud.
    if (completed || round?.status === "paused" ||
        (round && !round.current && (round.gradedCount === 1 || (round.gradedCount > 0 && round.gradedCount % 5 === 0)))) this.sync();
  }

  sync() {
    if (!this.checkpoint?.dirty || !navigator.onLine) return;
    this.requested = true;
    if (this.sending) return;
    this.sending = true;
    void queueProgressWrite(this.id, async () => {
      try {
        let conflicts = 0;
        while (this.requested && this.checkpoint.dirty) {
          this.requested = false;
          this.durable = await this.storage;
          if (!this.remote) {
            const cloud = await this.fetchSnapshot();
            this.checkpoint = restoreCheckpoint(this.id, this.checkpoint, { states: {}, sessions: [] }, cloud);
            this.remote = { automaticity: cloud.automaticity ?? null, states: cloud.states };
            this.rebased = true;
          }
          const seq = this.sequence;
          const { automaticity, states, pending, base } = this.checkpoint;
          const batch = pending.slice(0, 10);
          const changes = changedStates(states, this.remote.states);
          const patch = checkpointPatch(automaticity, this.remote.automaticity);
          const response = await accessRequest("/api/progress", {
            method: "POST", headers: { "X-Math-Access": this.token }, signal: AbortSignal.timeout(15000),
            body: JSON.stringify({ studentId: this.id, baseRevision: base,
              progress: { states: changes, automaticity: patch, sessions: batch } }),
          });
          if (Array.isArray(response.diverged) && response.diverged.length && ++conflicts <= 3) {
            const duplicates: CloudSession[] = response.diverged;
            const pending = this.pending.flatMap(round => {
              const match = duplicates.find(saved => saved.id === round.id);
              if (!match) return [round];
              const split = splitDivergedRound(round, match);
              return split ? [split] : [];
            });
            this.checkpoint = { ...this.checkpoint, pending, base: null };
            this.remote = null;
            this.durable = await this.store(duplicates.map(s => s.id));
            this.requested = true;
            continue;
          }
          if (response.conflict && ++conflicts <= 3) {
            this.remote = null;
            this.requested = true;
            continue;
          }
          if (!response.ok || !Number.isSafeInteger(response.revision)) throw new Error("Checkpoint was not confirmed.");
          const acknowledged = batch.map(s => s.id);
          const committed = { ...automaticity, revision: response.revision };
          this.remote = { automaticity: committed, states: { ...this.remote.states, ...changes } };
          const remaining = this.pending.filter(s => !acknowledged.includes(s.id));
          const changed = seq !== this.sequence;
          this.checkpoint = { ...this.checkpoint, base: response.revision, pending: remaining,
            dirty: changed || remaining.length > 0,
            automaticity: changed ? this.checkpoint.automaticity : committed };
          if (remaining.length) this.requested = true;
          this.durable = await this.store(acknowledged);
          if (seq === this.sequence && !this.checkpoint.dirty) {
            this.notify("", this.rebased ? committed : undefined);
            if (committed.session?.status === "ended") this.rebased = false;
          }
        }
      } catch (error) {
        this.notify(this.durable ? pendingMessage : unavailable);
        throw error;
      } finally { this.sending = false; }
    }).catch(() => { /* The outbox survives a rejected upload. */ });
  }

  async removeSession(sessionId: string) {
    this.checkpoint = { ...this.checkpoint, pending: this.pending.filter(s => s.id !== sessionId) };
    if (!await this.store([sessionId])) throw new Error("Unable to clear the saved copy on this device.");
  }
}
