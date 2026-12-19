import { challengeKeyFor, coldEligibility, type AutomaticProgress } from "./automaticity";
import { AUTOMATICITY_CONFIG as C } from "./automaticity-config";
import { answerFor, makeCards, type FactCard } from "./cards";
import type { Operation } from "./learning";

// Stable daily order for otherwise equal choices. The ordinary scheduler still
// shuffles the actual questions and decides whether each qualifies for a check.
function dailyRank(value: string) {
  let n = 0;
  for (const c of value) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return (n ^ (n >>> 16)) >>> 0;
}

export function dailyChallenge(progress: AutomaticProgress, operation: Operation, now: number) {
  const key = challengeKeyFor(operation, now, progress.timeZone);
  const deck = makeCards(operation);
  const saved = progress.challenges?.[operation];
  const savedIds = new Set(saved?.key === key ? saved.factIds : []);
  const previous = deck.filter(card => savedIds.has(card.id));
  const due = coldEligibility(progress, now);
  const group = (card: FactCard) => {
    const fact = progress.facts[card.id];
    if (due(card)) return "check";
    if (fact?.stage === "TRAINING") return "practice";
    if (!fact || (fact.stage === "UNASSESSED" && !fact.legacy?.attempts)) return "new";
    return "review";
  };
  const describe = (cards: FactCard[], completed: boolean) => {
    const mix = { check: 0, practice: 0, new: 0, review: 0 };
    for (const card of cards) mix[group(card)]++;
    return { key, cards, completed, mix };
  };
  if (previous.length === C.dailyChallengeFacts) return describe(previous, !!saved?.completed);

  const choices = deck.map(card => ({
    card, type: group(card), fact: progress.facts[card.id],
    rank: dailyRank(progress.learnerId + "/" + key + "/" + card.id),
  }));
  const pool = (kind: ReturnType<typeof group>) => choices.filter(c => c.type === kind);
  const checks = pool("check").sort((a, b) =>
    Number(a.fact.stage === "MAINTENANCE") - Number(b.fact.stage === "MAINTENANCE") ||
    (a.fact.dueAt ?? 0) - (b.fact.dueAt ?? 0) || a.rank - b.rank);
  const weak = pool("practice").sort((a, b) =>
    Number(b.fact.latest?.result === "WRONG_OR_ASSISTED") - Number(a.fact.latest?.result === "WRONG_OR_ASSISTED") ||
    (b.fact.latest?.responseMs ?? 0) - (a.fact.latest?.responseMs ?? 0) || a.rank - b.rank);
  const unseen = pool("new").sort((a, b) => a.rank - b.rank);
  const review = pool("review").sort((a, b) =>
    (a.fact.latest?.completedAt ?? 0) - (b.fact.latest?.completedAt ?? 0) || a.rank - b.rank);

  const selected: FactCard[] = [];
  const answers = new Set<number>();
  function take(from: typeof choices) {
    // Avoid one answer priming another when the pool allows it.
    const index = from.findIndex(item => !answers.has(answerFor(item.card)));
    if (index < 0) return;
    const [{ card }] = from.splice(index, 1);
    selected.push(card);
    answers.add(answerFor(card));
  }
  for (const list of [checks, weak, unseen, checks, weak]) take(list);
  const rest = [...checks, ...weak, ...unseen, ...review];
  while (selected.length < C.dailyChallengeFacts && rest.length) {
    const count = selected.length;
    take(rest);
    if (selected.length === count) selected.push(rest.shift()!.card);
  }
  return describe(selected, false);
}
