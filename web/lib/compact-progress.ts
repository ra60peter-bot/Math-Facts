import { practiceDate, unrelatedCount, type AutomaticProgress, type AttemptEvent } from "./automaticity";
import { AUTOMATICITY_CONFIG as C } from "./automaticity-config";
import { makeCards } from "./cards";
import { isRewardAttempt, recalledLater } from "./learning-rewards";

const cards = new Map([...makeCards("add"), ...makeCards("sub"), ...makeCards("mul")].map(c => [c.id, c]));
const completionWindow = Math.max(3, C.recentAnswerPrimingWindow, C.firstFastTrainingSuccessRetry.minimumUnrelatedQuestions);
const archivedSessionLimit = 256;
const displacedRoundLimit = 8;
const displacedAttemptLimit = 100; // Maximum scored attempts in a round.

// Keep recognized text in the round's own audit. Scoring and prior-round
// comparisons only need the numeric outcome and timing metadata.
function withoutTranscript(event: AttemptEvent): AttemptEvent {
  if (!event.heard) return event;
  const timeout = !event.correct && /^No answer (?:heard|within \d+ seconds)\.?$/i.test(event.heard.trim());
  return { ...event, heard: "", ...(timeout && { timeout: true }) };
}

// The session history and pending uploads live separately. The scheduler needs
// only the current round (including its results), spacing evidence and totals.
// Compaction is a storage transformation, so it preserves revision and updatedAt.
export function compactProgress(progress: AutomaticProgress): AutomaticProgress {
  const next = { ...progress };
  const earlier = progress.events.filter(e => e.sessionId !== progress.session?.id);
  if (earlier.length) {
    next.events = progress.events.filter(e => e.sessionId === progress.session?.id);
    const archive = progress.archive;
    const byFact = { ...archive?.byFact }, days = { ...archive?.days };
    const archived = new Set(archive?.sessionIds);
    const sessionIds = new Set(archived);
    let answers = archive?.answers ?? 0;
    for (const e of new Map(earlier.map(e => [e.id, e])).values()) {
      if (archived.has(e.sessionId) || e.learnerId !== progress.learnerId) continue;
      sessionIds.add(e.sessionId);
      if (!isRewardAttempt(e) || !cards.has(e.factId)) continue;
      answers++;
      const date = practiceDate(e.completedAt, progress.timeZone);
      days[date] = (days[date] ?? 0) + 1;
      const entry = { ...(byFact[e.factId] ?? { checks: 0, correct: 0, fast: 0 }) };
      if (!e.retry && (!entry.latest || e.completedAt >= entry.latest.completedAt)) entry.latest = withoutTranscript(e);
      if (e.qualifiedCold) {
        entry.checks++;
        if (e.correct && e.firstAnswerCorrect) entry.correct++;
        if (recalledLater(e)) entry.fast++;
      }
      byFact[e.factId] = entry;
    }
    next.archive = { ...archive, byFact, days, answers, sessionIds: [...sessionIds].slice(-archivedSessionLimit) };
  }

  // Incomplete rounds from other devices do not get an archive acknowledgement.
  // Keep at most eight sets of 100 scored answers without transcript copies.
  // A later completed outbox always supplies its full audit, even after eviction.
  if (progress.displacedEvents?.length) {
    const settled = new Set(next.archive?.sessionIds);
    if (next.session) settled.add(next.session.id);
    const kept = new Map<string, AttemptEvent[]>();
    const values = new Map(progress.displacedEvents.map(e => [e.id, e]));
    for (const e of [...values.values()].reverse()) {
      if (settled.has(e.sessionId) || e.learnerId !== progress.learnerId || !isRewardAttempt(e)) continue;
      if (!kept.has(e.sessionId) && kept.size >= displacedRoundLimit) continue;
      const round = kept.get(e.sessionId) ?? [];
      if (round.length < displacedAttemptLimit) round.push(withoutTranscript(e));
      kept.set(e.sessionId, round);
    }
    next.displacedEvents = [...kept.values()].flat().sort((a,b) => a.completedAt - b.completedAt);
  }

  // Keep the most recent prompt, feedback and legacy exposure per ordered fact.
  // Preserve presentation order so the adjacency guard sees the last prompt.
  const latest = new Map<string, number>();
  progress.exposures.forEach((e, i) => latest.set(e.factId + "/" + e.kind, i));
  if (latest.size < progress.exposures.length) {
    next.exposures = progress.exposures.filter((e, i) => latest.get(e.factId + "/" + e.kind) === i);
  }

  const removed = Math.max(0, progress.completions.length - completionWindow);
  if (removed) next.completions = progress.completions.slice(removed);
  for (const fact of Object.values(progress.facts)) {
    const card = cards.get(fact.id);
    const retry = fact.pendingRetry;
    if (!fact.latest?.heard && !(removed && retry && card)) continue;
    const copy = { ...fact };
    if (fact.latest?.heard) copy.latest = withoutTranscript(fact.latest);
    if (removed && retry && card) {
      // Only unrelated completions that actually passed the original retry
      // guards count. Same-answer drills can leave a retry pending indefinitely.
      copy.pendingRetry = {
        ...retry,
        archivedUnrelated: unrelatedCount(progress, card, retry, removed),
        afterCompletion: Math.max(0, retry.afterCompletion - removed),
      };
    }
    if (next.facts === progress.facts) next.facts = { ...progress.facts };
    next.facts[fact.id] = copy;
  }
  return next;
}
