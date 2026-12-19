import type { AttemptEvent } from "./automaticity";
import { AUTOMATICITY_CONFIG } from "./automaticity-config";

type Attempt = { answerCorrect: boolean; responseMs: number; heard?: string; audit?: AttemptEvent };
export function isScoredAttempt(attempt: Attempt) {
  return !attempt.audit?.unrecognized && !attempt.audit?.disputed && attempt.audit?.result !== "INVALID" && attempt.audit?.result !== "ABANDONED";
}
export function isCorrectAttempt(attempt: Attempt) {
  return attempt.answerCorrect && attempt.audit?.firstAnswerCorrect !== false && !attempt.audit?.assisted;
}
export function isTimeout(attempt: Attempt) {
  // Older sessions saved the reason as the transcript, before the audit flag
  // existed. A spoken answer exactly at the deadline still has a real time.
  return attempt.audit?.timeout === true || (!attempt.answerCorrect &&
    /^No answer (?:heard|within \d+ seconds)\.?$/i.test((attempt.heard || attempt.audit?.heard || "").trim()));
}
export function hasComparableTime(attempt: Attempt) {
  return isScoredAttempt(attempt) && !isTimeout(attempt) && !attempt.audit?.retry && attempt.audit?.timingReliable !== false && Number.isFinite(attempt.responseMs) && attempt.responseMs > 0;
}
export function responseSeconds(ms: number) {
  // Avoid displaying 1.50 for a response just beyond the automaticity goal.
  const goal = AUTOMATICITY_CONFIG.automaticityTargetMs;
  const seconds = ms / 1000, rounded = seconds.toFixed(2);
  return ms > goal && rounded === (goal / 1000).toFixed(2) ? seconds.toFixed(3) : rounded;
}
// Use the same wording before and after a recognition result becomes final.
export function timedCorrectFeedback(ms: number) {
  const elapsed = responseSeconds(ms);
  return ms <= AUTOMATICITY_CONFIG.automaticityTargetMs
    ? { text: `Correct! ⚡ · ${elapsed} seconds`, tone: "good" as const }
    : { text: `Correct! · ${elapsed} seconds · Building speed`, tone: "slow" as const };
}

export function practiceMetrics<T extends Attempt>(attempts: T[]) {
  const scored = attempts.filter(isScoredAttempt), timed = scored.filter(hasComparableTime);
  const mean = (values: T[]) => values.length ? values.reduce((sum, a) => sum + a.responseMs, 0) / values.length : null;
  return { scored, timed, correct: scored.filter(isCorrectAttempt).length, timeouts: scored.filter(isTimeout).length,
    averageMs: mean(timed), correctAverageMs: mean(timed.filter(isCorrectAttempt)) };
}
