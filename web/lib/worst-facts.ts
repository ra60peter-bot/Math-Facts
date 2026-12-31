import { makeCards, type FactCard } from "./cards";
import type { AutomaticProgress } from "./automaticity";
import type { Operation } from "./learning";
import type { ReportAttempt, ReportSession } from "./progress-report";
import { hasComparableTime, isScoredAttempt } from "./practice-metrics";

export const WORST_FACT_OPTIONS = [5, 10, 15, 20, 30] as const;
const RECENT_ATTEMPTS = 10;
const RECENCY_WEIGHT = 0.8;
export type RankedFact = { card: FactCard; errorRate: number; correctMs: number | null; attempts: number; lastAt: number };

// Rank ordered facts within one student's operation. Errors take priority over
// speed; the latest ten first attempts are weighted toward recent performance.
// A retry/dispute is not evidence of weakness, and unknown timing is not speed.
export function rankWorstFacts(operation: Operation, sessions: ReportSession[], progress?: AutomaticProgress | null, focus?: number): RankedFact[] {
  const cards = makeCards(operation);
  const validIds = new Set(cards.map(card => card.id));
  const attempts = new Map<string, ReportAttempt>();
  for (const session of sessions) {
    if (session.operation !== operation) continue;
    for (const attempt of session.attempts) {
      if (attempt.operation !== operation) continue;
      if (progress && attempt.audit?.learnerId && attempt.audit.learnerId !== progress.learnerId) continue;
      attempts.set(attempt.id, attempt);
    }
  }
  // The latest scheduler result may precede a completed session (or survive
  // archived history). Include it once, without replacing a disputed record.
  for (const card of cards) {
    const latest = progress?.facts[card.id]?.latest;
    if (!latest || attempts.has(latest.id) || latest.learnerId !== progress?.learnerId) continue;
    attempts.set(latest.id, { id: latest.id, fact: "", operation, answerCorrect: latest.correct,
      responseMs: latest.responseMs, at: new Date(latest.completedAt).toISOString(), audit: latest });
  }
  const grouped = new Map<string, ReportAttempt[]>();
  for (const attempt of attempts.values()) {
    if (!isScoredAttempt(attempt) || attempt.audit?.retry || !Number.isFinite(Date.parse(attempt.at))) continue;
    const match = attempt.fact.trim().match(/^(\d+)\s*[+×x*−-]\s*(\d+)$/i);
    const id = attempt.audit?.factId ?? (match ? `${operation}-${Number(match[1])}-${Number(match[2])}` : "");
    if (!validIds.has(id)) continue;
    const history = grouped.get(id) ?? [];
    history.push(attempt); grouped.set(id, history);
  }
  const ranked: RankedFact[] = [];
  for (const card of cards) {
    // Toughest 5 retires verified facts. A later lapse makes them eligible again.
    if (focus === 5 && progress?.facts[card.id]?.stage === "MAINTENANCE") continue;
    const recent = (grouped.get(card.id) ?? []).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, RECENT_ATTEMPTS);
    if (!recent.length) continue; // Unseen is unknown, not demonstrated weakness.
    let weight = 0, errors = 0, timedWeight = 0, duration = 0;
    recent.forEach((attempt, index) => {
      const w = RECENCY_WEIGHT ** index;
      const correct = attempt.answerCorrect && (!attempt.audit || (attempt.audit.firstAnswerCorrect && !attempt.audit.assisted));
      weight += w;
      if (!correct) errors += w;
      else if (hasComparableTime(attempt)) { timedWeight += w; duration += w * attempt.responseMs; }
    });
    ranked.push({ card, errorRate: errors / weight, correctMs: timedWeight ? duration / timedWeight : null,
      attempts: recent.length, lastAt: Date.parse(recent[0].at) });
  }
  return ranked.sort((a, b) => b.errorRate - a.errorRate || (b.correctMs ?? -1) - (a.correctMs ?? -1)
    || a.lastAt - b.lastAt || a.card.id.localeCompare(b.card.id));
}
