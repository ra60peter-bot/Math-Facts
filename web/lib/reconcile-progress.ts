import { applyAttemptResult, coldEligible, practiceDate, startAutomaticSession, type AttemptEvent, type AutomaticProgress } from "./automaticity";
import { makeCards } from "./cards";
import type { CloudSession } from "./cloud-progress";
import { compactProgress } from "./compact-progress";
import { isRewardAttempt } from "./learning-rewards";

const cards = new Map([...makeCards("add"), ...makeCards("sub"), ...makeCards("mul")].map(c => [c.id, c]));
const differentLearner = () => new Error("Cannot combine practice from different students.");

function chooseRound(remote: AutomaticProgress, local: AutomaticProgress) {
  const r = remote.session, l = local.session;
  if (!l || remote.archive?.sessionIds?.includes(l.id)) return remote;
  if (!r) return local;
  if (r.id === l.id) {
    // A later device timestamp alone must never reopen a completed round or
    // replace an acknowledged answer with its earlier in-flight presentation.
    if (r.status === "ended") return remote;
    if (r.presentedCount !== l.presentedCount) return r.presentedCount > l.presentedCount ? remote : local;
    if (Boolean(r.current) !== Boolean(l.current)) return r.current ? local : remote;
    if (l.status === "ended") return local;
    // A rebase can increase the server revision while the student is still
    // reviewing the last answer. Honor a final decision over the earlier grade.
    const previous = remote.events.at(-1), incoming = local.events.at(-1);
    if (previous && incoming && previous.id === incoming.id) {
      if (!!previous.disputed !== !!incoming.disputed) return previous.disputed ? remote : local;
      if (!!previous.unrecognized !== !!incoming.unrecognized) return previous.unrecognized ? local : remote;
    }
    if (remote.revision !== local.revision) return remote.revision > local.revision ? remote : local;
    return remote.updatedAt >= local.updatedAt ? remote : local;
  }
  if (l.status !== "ended") return local;
  if (r.status !== "ended") return remote;
  return (l.endedAt ?? l.startedAt) > (r.endedAt ?? r.startedAt) ? local : remote;
}

// Another tab can persist an independently completed outbox entry while the
// snapshot still points at an earlier checkpoint of that very same round.
function finishRecoveredRound(progress: AutomaticProgress, pending: CloudSession[]) {
  const session = progress.session;
  if (!session || session.status === "ended") return progress;
  const completed = pending.find(s => s.id === session.id);
  if (!completed) return progress;
  const audits = [...new Map(completed.attempts.flatMap(a => a.audit ? [[a.id, a.audit] as const] : [])).values()];
  const ids = new Set(audits.map(e => e.id));
  if (progress.events.some(e => isRewardAttempt(e) && !ids.has(e.id))) return progress;
  const counts: Record<string, number> = {};
  const scored = audits.filter(isRewardAttempt);
  for (const e of scored) counts[e.factId] = (counts[e.factId] ?? 0) + 1;
  const endedAt = Date.parse(completed.endedAt);
  return { ...progress, answerExposure: null, session: {
    ...session, status: "ended" as const, current: null, counts, gradedCount: scored.length,
    presentedCount: Math.max(audits.length,session.presentedCount), endedAt: Number.isFinite(endedAt) ? endedAt : progress.updatedAt,
  } };
}

// A recovered outbox can outlive its local scheduler snapshot. Replay only
// genuinely newer evidence, using the same transitions as interactive grading.
function recoverOutcomes(base: AutomaticProgress, events: AttemptEvent[]) {
  let state = { ...base, events: [], session: null } as AutomaticProgress;
  for (const e of events) {
    const card = cards.get(e.factId);
    if (!card || !isRewardAttempt(e) || e.retry || (state.facts[e.factId]?.latest?.completedAt ?? -Infinity) >= e.completedAt) continue;
    if (state.session?.id !== e.sessionId) {
      state = startAutomaticSession({ ...state, session: null, events: [] }, {
        id: e.sessionId, cards: [card], operation: card.operation, targetCount: 100,
      }, () => e.presentedAt);
    }
    state.session!.current = {
      id: e.id, fact: card, kind: e.kind, presentedAt: e.presentedAt,
      coldEligible: e.qualifiedCold && coldEligible(state, card, e.presentedAt),
    };
    state = applyAttemptResult(state, {
      presentationId: e.id, correct: e.correct, firstAnswerCorrect: e.firstAnswerCorrect,
      responseMs: e.responseMs, timingReliable: e.timingReliable, assisted: e.assisted, timeout: e.timeout,
      confirmedWrong: !e.correct && e.timingReliable === false,
    }, () => e.completedAt);
  }
  return state.facts;
}

// The remote archive is the common baseline. Adding two aggregate snapshots
// would double rewards for every round that both devices had already synced.
// Only the unsent session audits and the changed round are merged into it.
export function reconcileProgress(remote: AutomaticProgress, local: AutomaticProgress, pending: CloudSession[]): AutomaticProgress {
  if (remote.learnerId !== local.learnerId) throw differentLearner();
  const server = compactProgress(remote), device = compactProgress(local);
  const preferred = chooseRound(server, device);
  const winner = finishRecoveredRound(preferred, pending);
  const recoveredRound = winner !== preferred;
  const acknowledged = new Set(server.archive?.sessionIds);
  const remoteEvents = new Map([...(server.displacedEvents ?? []), ...server.events].map(e => [e.id, e]));
  const events = new Map(remoteEvents);
  const incoming = new Map<string, AttemptEvent>();
  const unfinished = new Set(server.displacedEvents?.map(e => e.sessionId));
  if (server.session && server.session.status !== "ended") unfinished.add(server.session.id);
  if (device.session?.status === "ended") unfinished.delete(device.session.id);
  for (const round of pending) unfinished.delete(round.id);
  if (winner.session) unfinished.delete(winner.session.id);
  function accept(e: AttemptEvent, fromPending = false) {
    if (e.learnerId !== server.learnerId) throw differentLearner();
    if (acknowledged.has(e.sessionId) || !cards.has(e.factId)) return;
    if (e.sessionId === server.session?.id && (server.session.status === "ended" ||
      (preferred === server && !(fromPending && recoveredRound) && e.sessionId === device.session?.id))) return;
    incoming.set(e.id, e);
    events.set(e.id, e);
  }
  for (const e of device.events) accept(e);
  for (const round of pending) {
    for (const { id, audit } of round.attempts) {
      if (!audit) continue; // Legacy history cannot establish verification.
      if (audit.sessionId !== round.id || audit.id !== id) throw new Error("Inconsistent practice audit.");
      accept(audit,true);
    }
  }
  const ordered = [...events.values()].sort((a,b) => a.completedAt - b.completedAt);
  const facts = { ...server.facts };
  const retrySource = new Map<string, AutomaticProgress>();
  for (const [id, fact] of Object.entries(device.facts)) {
    const prior = facts[id];
    const replaced = prior?.latest && incoming.get(prior.latest.id);
    // A deliberate dispute can roll an earlier wrong grade back to the
    // pre-answer state, even if that state has no previous scored result.
    const rolledBack = replaced?.disputed && replaced.factId === id;
    if (!prior || rolledBack || (fact.latest && incoming.has(fact.latest.id) &&
      (fact.latest.completedAt > (prior.latest?.completedAt ?? -Infinity) ||
        (preferred === device && replaced && fact.latest.id === prior.latest?.id)))) {
      facts[id] = { ...fact, everVerifiedAutomatic: fact.everVerifiedAutomatic || !!prior?.everVerifiedAutomatic };
      retrySource.set(id, device);
    } else if (fact.everVerifiedAutomatic && !prior.everVerifiedAutomatic) {
      facts[id] = { ...prior, everVerifiedAutomatic: true };
    }
    // Preserve an earned comeback, but never transfer a provisional miss
    // from a superseded or disputed answer onto the winning checkpoint.
    if ((fact.madeComeback || prior?.madeComeback) && !facts[id].madeComeback) {
      facts[id] = { ...facts[id], madeComeback: true };
    }
  }
  const missing = ordered.filter(e => incoming.has(e.id) && !remoteEvents.has(e.id)
    && (facts[e.factId]?.latest?.completedAt ?? -Infinity) < e.completedAt);
  const recovered = missing.length ? recoverOutcomes({ ...server, facts }, missing) : facts;

  const exposures = [...server.exposures, ...device.exposures];
  const completions = new Map<string, AutomaticProgress["completions"][number]>();
  const completionKey = (id: string, at: number) => id + "/" + at;
  const staleRound = preferred === server && server.session?.id === device.session?.id;
  const tail = staleRound ? server.completions : [...server.completions,...device.completions];
  for (const c of tail) completions.set(completionKey(c.factId, c.at), c);
  for (const e of incoming.values()) {
    const old = remoteEvents.get(e.id);
    if (old) completions.delete(completionKey(old.factId, old.completedAt));
    exposures.push({ factId: e.factId, familyId: e.familyId, answer: e.answer, at: e.presentedAt,
      date: practiceDate(e.presentedAt, server.timeZone), kind: "prompt", presentationId: e.id });
    if (isRewardAttempt(e)) completions.set(completionKey(e.factId,e.completedAt), {
      factId: e.factId, familyId: e.familyId, answer: e.answer, at: e.completedAt,
    });
  }
  const merged = [...completions.values()].sort((a,b) => a.at - b.at);
  for (const [id, fact] of Object.entries(recovered)) {
    const retry = fact.pendingRetry;
    if (!retry) continue;
    // Indices reference the old device's tail. Ignore already-counted records
    // preceding that tail, and let compaction carry newly eligible credit.
    const source = retrySource.get(id) ?? server;
    const firstKept = retry.archivedUnrelated ? source.completions[0]?.at ?? -Infinity : -Infinity;
    const index = merged.findIndex(e => e.at > retry.anchorAt && e.at >= firstKept);
    recovered[id] = { ...fact, pendingRetry: { ...retry, afterCompletion: index < 0 ? merged.length : index } };
  }
  // Retain completed challenges when two devices practice different subjects
  // or one device replays an earlier checkpoint of the same day's challenge.
  const challenges = { ...server.challenges };
  const titles = { ...server.titles };
  for (const op of ["add", "sub", "mul"] as const) {
    const title = device.titles?.[op];
    if (title) titles[op] = { table: titles[op]?.table ?? title.table, champion: !!(titles[op]?.champion || title.champion) };
    const other = device.challenges?.[op], saved = challenges[op];
    if (!other) continue;
    if (!saved || (saved.key === other.key ? other.completed && !saved.completed : other.startedAt > saved.startedAt)) {
      challenges[op] = other;
    }
  }
  return compactProgress({
    ...server, facts: recovered, events: ordered.filter(e => !unfinished.has(e.sessionId)),
    ...(Object.keys(challenges).length ? { challenges } : {}),
    ...(Object.keys(titles).length ? { titles } : {}),
    displacedEvents: ordered.filter(e => unfinished.has(e.sessionId)),
    exposures: exposures.sort((a,b) => a.at - b.at), completions: merged,
    session: winner.session, answerExposure: winner.answerExposure,
    revision: Math.max(remote.revision, local.revision) + 1, updatedAt: Math.max(remote.updatedAt, local.updatedAt),
  });
}
