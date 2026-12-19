import { practiceDate, type AutomaticProgress } from "./automaticity";
import { AUTOMATICITY_CONFIG as C } from "./automaticity-config";
import { makeCards } from "./cards";
import type { Operation } from "./learning";
import { hasComparableTime, isCorrectAttempt, isScoredAttempt } from "./practice-metrics";
import type { ReportAttempt, ReportSession } from "./progress-report";

type Evidence = Pick<AutomaticProgress, "facts"> & Partial<Pick<AutomaticProgress, "learnerId" | "timeZone" | "archive" | "titles">>;
type Achievement = {
  id: string; title: string; goal: string; earned: boolean; detail: string;
};

function recordedFact(attempt: ReportAttempt) {
  if (attempt.audit) return attempt.audit.factId;
  const pair = attempt.fact.trim().match(/^(\d+)\s*[+×x*−-]\s*(\d+)$/i);
  return pair ? [attempt.operation, Number(pair[1]), Number(pair[2])].join("-") : "";
}

// Only requested when opening a progress report. No extra history is fetched.
// Speed records compare the first response to each ordered fact across matching
// sets. Different operations, smaller subsets and same-day drills can't compete.
export function achievementProgress(operation: Operation, sessions: ReportSession[], progress?: Evidence | null): Achievement[] {
  const deck = makeCards(operation);
  const ids = new Set(deck.map(card => card.id));
  const zone = progress?.timeZone ?? "UTC";
  const facts = progress?.facts ?? {};
  const fast = new Set<string>();
  const remembered = new Set<string>();
  const missed = new Map<string, number>();
  const days = new Map<string, Set<string>>();
  const records = new Map<string, { day: string; total: number }>();
  const seen = new Set<string>();
  let bestGain = 0;
  const history = sessions.filter(s => s.operation === operation)
    .sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
  for (const round of history) {
    const first = new Map<string, number | null>();
    for (const a of [...round.attempts].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) {
      const id = recordedFact(a), at = Date.parse(a.at);
      const audit = a.audit;
      if (a.operation !== operation || !ids.has(id) || !Number.isFinite(at) || seen.has(a.id) ||
          (audit?.learnerId && progress?.learnerId && audit.learnerId !== progress.learnerId) ||
          (audit?.sessionId && audit.sessionId !== round.id) || !isScoredAttempt(a)) continue;
      seen.add(a.id);
      if (first.has(id)) continue;
      first.set(id, null);
      if (audit?.retry) continue;
      if (!isCorrectAttempt(a)) {
        missed.set(id, Math.min(missed.get(id) ?? Infinity, at));
        continue;
      }
      // Unverified timing can document practice, but never a speed record.
      const day = practiceDate(at, zone);
      const practiced = days.get(day) ?? new Set<string>();
      practiced.add(id);
      days.set(day, practiced);
      if (!hasComparableTime(a)) continue;
      first.set(id, a.responseMs);
      if (a.responseMs <= C.automaticityTargetMs) {
        fast.add(id);
        if (audit?.qualifiedCold) remembered.add(id);
      }
    }
    if (first.size < 3 || !Number.isFinite(Date.parse(round.endedAt))) continue;
    const times = [...first.values()];
    if (times.some(ms => ms === null)) continue;
    const total = times.reduce<number>((sum, ms) => sum + (ms ?? 0), 0);
    const signature = [...first.keys()].sort().join(",");
    const day = practiceDate(Date.parse(round.endedAt), zone);
    const prior = records.get(signature);
    if (prior && day !== prior.day && total < prior.total) bestGain = Math.max(bestGain, (prior.total - total) / first.size);
    if (!prior || total < prior.total) records.set(signature, { day, total });
  }

  const groups = new Map<number, string[]>();
  let mastered = 0, comeback = false;
  for (const { id, a } of deck) {
    const fact = facts[id];
    const row = groups.get(a) ?? [];
    row.push(id);
    groups.set(a, row);
    if (fact?.stage === "MAINTENANCE") mastered++;
    if (fact?.madeComeback || (fact?.stage === "MAINTENANCE" && fact.firstColdAt != null &&
        (missed.get(id) ?? Infinity) < fact.firstColdAt)) comeback = true;
    // Verified status and archived recall checks remain valid even when
    // visible session history has been cleared.
    if (fact?.everVerifiedAutomatic || (progress?.archive?.byFact[id]?.fast ?? 0) > 0) {
      remembered.add(id);
      fast.add(id);
    }
  }
  const bestTable = [...groups.entries()].filter(([, group]) => group.length >= 5)
    .map(([a, group]) => ({ a, total: group.length, done: group.filter(id => facts[id]?.stage === "MAINTENANCE").length }))
    .sort((a,b) => (b.done / b.total) - (a.done / a.total) || b.total - a.total)[0];
  const consistent = [...days.values()].filter(day => day.size >= 3).length;
  const titles = progress?.titles?.[operation];
  const goal = (n: number, max: number, unit: string) => Math.min(n, max) + " / " + max + " " + unit;
  return [
    { id:"lightning", title:"Lightning recall", goal:"Answer three different facts within 1.50s on your first try.",
      earned:fast.size >= 3, detail:goal(fast.size, 3, "facts") },
    { id:"memory", title:"Memory master", goal:"Recall three different facts quickly on later spaced checks.",
      earned:remembered.size >= 3, detail:goal(remembered.size, 3, "facts") },
    { id:"personal-best", title:"Personal best", goal:"Beat your first-try average on a later day with the same three or more facts all correct.",
      earned:bestGain > 0, detail:bestGain > 0 ? (bestGain < 10 ? "Under 0.01s" : (bestGain / 1000).toFixed(2) + "s") + " faster" : "Try a matching set" },
    { id:"comeback", title:"Comeback", goal:"Master a fact you previously missed.",
      earned:comeback, detail:comeback ? "Mastered after a miss" : "Keep reviewing" },
    { id:"table", title:"Perfect table", goal:operation === "sub" ? "Master every subtraction fact starting with one number from 6 to 10."
        : "Master every fact starting with the same number.",
      earned:!!titles?.table || bestTable.done === bestTable.total, detail:titles?.table ? "Mastered the " + titles.table + " table" :
        bestTable.done ? "Starting with " + bestTable.a + " · " + goal(bestTable.done, bestTable.total, "facts") : "Choose any table" },
    { id:"consistency", title:"Consistency", goal:"Get three different facts right on each of three days. Gaps are fine.",
      earned:consistent >= 3, detail:goal(consistent, 3, "days") },
    { id:"champion", title:"Subject champion", goal:"Master every fact in this operation through later spaced checks.",
      earned:!!titles?.champion || mastered === deck.length,
      detail:titles?.champion ? "All " + deck.length + " mastered together" : goal(mastered, deck.length, "facts") },
  ];
}
