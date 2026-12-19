import { practiceDate, type AutomaticProgress, type AttemptEvent } from "./automaticity";
import { AUTOMATICITY_CONFIG } from "./automaticity-config";

export const isRewardAttempt = (e: AttemptEvent) => e.result !== "INVALID" && e.result !== "ABANDONED" && !e.disputed && !e.unrecognized;
const independent = (e: AttemptEvent) => isRewardAttempt(e) && !e.retry && !e.assisted && e.firstAnswerCorrect && e.correct;
const timed = (e: AttemptEvent) => independent(e) && e.timingReliable !== false && Number.isFinite(e.responseMs) && e.responseMs >= 0;
export const recalledLater = (e: AttemptEvent) => timed(e) && e.qualifiedCold && e.responseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs;
const uniqueEvents = (events: AttemptEvent[]) => [...new Map(events.map(e => [e.id, e])).values()].sort((a, b) => a.completedAt - b.completedAt);

export function roundHighlights(progress: AutomaticProgress, sessionId: string) {
  const events = uniqueEvents([...(progress.displacedEvents ?? []), ...progress.events]);
  const round = events.filter(e => e.sessionId === sessionId && isRewardAttempt(e));
  const firstAt = Math.min(...events.filter(e => e.sessionId === sessionId).map(e => e.presentedAt));
  const earlier = events.filter(e => e.sessionId !== sessionId && e.completedAt <= firstAt && isRewardAttempt(e));
  const prior = new Map<string, AttemptEvent>();
  const seen = new Set<string>();
  for (const [id, item] of Object.entries(progress.archive?.byFact ?? {})) {
    if (item.latest && item.latest.completedAt > firstAt) continue;
    seen.add(id);
    if (item.latest) prior.set(id, item.latest);
  }
  for (const e of earlier) {
    seen.add(e.factId);
    if (!e.retry && (prior.get(e.factId)?.completedAt ?? -Infinity) <= e.completedAt) prior.set(e.factId, e);
  }
  const grouped = new Map<string, AttemptEvent[]>();
  for (const e of round) grouped.set(e.factId, [...(grouped.get(e.factId) ?? []), e]);
  let explored = 0, recovered = 0, faster = 0, remembered = 0;
  for (const [id, attempts] of grouped) {
    const before = prior.get(id);
    // Compare independent FIRST answers, not a corrected or repeated answer.
    const first = attempts[0];
    if (!seen.has(id) && !progress.facts[id]?.legacy?.attempts) explored++;
    if (before && !before.correct && independent(first)) recovered++;
    if (before && timed(before) && before.responseMs > AUTOMATICITY_CONFIG.automaticityTargetMs && timed(first) && first.responseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs) faster++;
    if (attempts.some(recalledLater)) remembered++;
  }
  return { explored, recovered, faster, remembered, distinct: grouped.size, attempts: round.length };
}

export type RewardSlot = "hat" | "glasses" | "expression" | "background" | "celebration";
export const GUMDROP_REWARDS = [
  { id: "star-hat", slot: "hat", name: "Star cap", icon: "★", goal: "Record 10 practice answers", metric: "answers", target: 10 },
  { id: "violet-glasses", slot: "glasses", name: "Violet shades", icon: "◉", goal: "Practice 10 answers on 3 different days", metric: "days", target: 3 },
  { id: "big-grin", slot: "expression", name: "Big grin", icon: "☺", goal: "Remember 5 different facts on later checks", metric: "remembered", target: 5 },
  { id: "starry-sky", slot: "background", name: "Starry sky", icon: "✦", goal: "Master 10 different facts", metric: "mastered", target: 10 },
  { id: "party-sparkles", slot: "celebration", name: "Party sparkles", icon: "✧", goal: "Practice 10 answers on 5 different days", metric: "days", target: 5 },
] as const;

function calculateRewards(progress?: AutomaticProgress | null, sessionId?: string) {
  const archive = progress?.archive;
  const dates = new Map(Object.entries(archive?.days ?? {}));
  const remembered = new Set(Object.entries(archive?.byFact ?? {}).filter(([, item]) => item.fast > 0).map(([id]) => id));
  const events = uniqueEvents([...(progress?.displacedEvents ?? []), ...(progress?.events ?? [])]).filter(isRewardAttempt);
  const metrics = {
    answers: archive?.answers ?? 0,
    days: [...dates.values()].filter(count => count >= 10).length,
    remembered: remembered.size,
    mastered: Object.values(progress?.facts ?? {}).filter(f => f.everVerifiedAutomatic).length,
  };
  const count = (e: AttemptEvent) => {
    const date = practiceDate(e.completedAt, progress?.timeZone ?? "UTC");
    const daily = (dates.get(date) ?? 0) + 1;
    dates.set(date, daily);
    if (daily === 10) metrics.days++;
    if (recalledLater(e)) remembered.add(e.factId);
    metrics.remembered = remembered.size;
    metrics.answers++;
  };
  for (const e of events) if (e.sessionId !== sessionId) count(e);
  const before = { ...metrics };
  if (sessionId !== undefined) for (const e of events) if (e.sessionId === sessionId) count(e);
  const earned = GUMDROP_REWARDS.map(reward => ({ ...reward, current: metrics[reward.metric], unlocked: metrics[reward.metric] >= reward.target }));
  return { earned, before };
}

export function rewardProgress(progress?: AutomaticProgress | null) {
  return calculateRewards(progress).earned;
}

export function newRoundRewards(progress: AutomaticProgress, sessionId: string) {
  const { earned, before } = calculateRewards(progress, sessionId);
  // The snapshot retains lifetime mastery. A prior mastery count is unavailable.
  return earned.filter(r => r.metric !== "mastered" && r.unlocked && before[r.metric] < r.target);
}

export type GumdropOutfit = Partial<Record<RewardSlot, string>>;
export function validateOutfit(value: unknown, unlocked?: Set<string>): GumdropOutfit {
  if (!value || typeof value !== "object") return {};
  const result: GumdropOutfit = {};
  for (const reward of GUMDROP_REWARDS) {
    if ((value as GumdropOutfit)[reward.slot] === reward.id && (!unlocked || unlocked.has(reward.id))) result[reward.slot] = reward.id;
  }
  return result;
}
