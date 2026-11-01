import { practiceDate, type AutomaticProgress, type AttemptEvent } from "./automaticity";
import { AUTOMATICITY_CONFIG } from "./automaticity-config";

const scored = (e: AttemptEvent) => e.result !== "INVALID" && e.result !== "ABANDONED" && !e.disputed;
const independent = (e: AttemptEvent) => scored(e) && !e.retry && !e.assisted && e.firstAnswerCorrect && e.correct;
const timed = (e: AttemptEvent) => independent(e) && e.timingReliable !== false && Number.isFinite(e.responseMs) && e.responseMs >= 0;
const recalledLater = (e: AttemptEvent) => timed(e) && e.qualifiedCold && e.responseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs;
const uniqueEvents = (events: AttemptEvent[]) => [...new Map(events.map(e => [e.id, e])).values()].sort((a, b) => a.completedAt - b.completedAt);

export function roundHighlights(progress: AutomaticProgress, sessionId: string) {
  const events = uniqueEvents(progress.events);
  const round = events.filter(e => e.sessionId === sessionId && scored(e));
  const firstAt = Math.min(...events.filter(e => e.sessionId === sessionId).map(e => e.presentedAt));
  const earlier = events.filter(e => e.sessionId !== sessionId && e.completedAt <= firstAt && scored(e));
  const prior = new Map(earlier.filter(e => !e.retry).map(e => [e.factId, e]));
  const grouped = new Map<string, AttemptEvent[]>();
  for (const e of round) grouped.set(e.factId, [...(grouped.get(e.factId) ?? []), e]);
  let explored = 0, recovered = 0, faster = 0, remembered = 0;
  for (const [id, attempts] of grouped) {
    const before = prior.get(id);
    // Compare independent FIRST answers, not a corrected or repeated answer.
    const first = attempts[0];
    if (!earlier.some(e => e.factId === id) && !progress.facts[id]?.legacy?.attempts) explored++;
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

export function rewardProgress(progress?: AutomaticProgress | null) {
  const events = uniqueEvents(progress?.events ?? []).filter(scored);
  const dates = new Map<string, number>();
  for (const e of events) {
    const date = practiceDate(e.completedAt, progress?.timeZone ?? "UTC");
    dates.set(date, (dates.get(date) ?? 0) + 1);
  }
  const metrics = {
    answers: events.length,
    days: [...dates.values()].filter(count => count >= 10).length,
    remembered: new Set(events.filter(recalledLater).map(e => e.factId)).size,
    mastered: Object.values(progress?.facts ?? {}).filter(f => f.everVerifiedAutomatic).length,
  };
  return GUMDROP_REWARDS.map(reward => ({ ...reward, current: metrics[reward.metric], unlocked: metrics[reward.metric] >= reward.target }));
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
