import { hasComparableTime, isCorrectAttempt, isScoredAttempt, isTimeout, practiceMetrics } from "./practice-metrics";
import { answerFor, makeCards, type FactCard } from "./cards";
import { AUTOMATICITY_CONFIG } from "./automaticity-config";
import type { AutomaticProgress, AttemptEvent } from "./automaticity";
import type { Operation } from "./learning";

export type ReportAttempt = { id: string; fact: string; operation: Operation; answerCorrect: boolean; responseMs: number; at: string; audit?: AttemptEvent };
export type ReportSession = { id: string; operation: Operation; endedAt: string; attempts: ReportAttempt[] };
export type ReportProgress = Pick<AutomaticProgress, "facts"> & Partial<Pick<AutomaticProgress, "learnerId">>;
export const reportLabels = {
  practice: "Needs practice", slow: "Correct · building speed", fast: "Fast · verifying",
  mastered: "Mastered", untimed: "Correct · speed unverified", unseen: "Not practiced",
} as const;
export type ReportStatus = keyof typeof reportLabels;
export const reportOperations: Record<Operation, string> = { add: "Addition", sub: "Subtraction", mul: "Multiplication" };
export function factLabel(card: FactCard) { return `${card.a} ${card.operation === "add" ? "+" : card.operation === "sub" ? "−" : "×"} ${card.b}`; }
const valid = (a: ReportAttempt) => Number.isFinite(a.responseMs) && a.responseMs >= 0 && isScoredAttempt(a);
function metrics(attempts: ReportAttempt[]) {
  const { scored, correct, timed, correctAverageMs } = practiceMetrics(attempts);
  return { count: scored.length, correct, timedCorrect: timed.filter(isCorrectAttempt).length,
    accuracy: scored.length ? correct / scored.length * 100 : null, averageMs: correctAverageMs };
}
function attemptFactId(a: ReportAttempt) {
  if (a.audit?.factId) return a.audit.factId;
  const match = a.fact.trim().match(/^(\d+)\s*[+×x*−-]\s*(\d+)$/i);
  return match ? `${a.operation}-${Number(match[1])}-${Number(match[2])}` : null;
}

// Compare the same ordered facts in both periods. Giving each fact one vote
// prevents extra repetitions of one easy fact from making a round look faster.
function comparableSpeeds(previous: ReportAttempt[], recent: ReportAttempt[]) {
  function averages(attempts: ReportAttempt[]) {
    const facts = new Map<string, { total: number; count: number }>();
    for (const attempt of attempts) {
      if (!hasComparableTime(attempt) || !isCorrectAttempt(attempt)) continue;
      const id = attemptFactId(attempt)!;
      const total = facts.get(id) ?? { total: 0, count: 0 };
      total.total += attempt.responseMs;
      total.count++;
      facts.set(id, total);
    }
    return new Map([...facts].map(([id, entry]) => [id, entry.total / entry.count]));
  }
  const before = averages(previous), after = averages(recent);
  const shared = [...before.keys()].filter(key => after.has(key));
  if (shared.length < 3) return null;
  const mean = (values: Map<string, number>) => shared.reduce((n, key) => n + values.get(key)!, 0) / shared.length;
  return { count: shared.length, previousMs: mean(before), recentMs: mean(after) };
}

export function buildProgressReport(operation: Operation, sessions: ReportSession[], progress?: ReportProgress | null) {
  const cards = makeCards(operation);
  const ids = new Set(cards.map(c => c.id));
  const subject = sessions.filter(s => s.operation === operation);
  const belongs = (a: ReportAttempt) => a.operation === operation &&
    (!progress?.learnerId || !a.audit?.learnerId || progress.learnerId === a.audit.learnerId);
  // A disputed result can briefly coexist with its earlier scored version
  // while an offline tab syncs. A dispute always supersedes the old grade.
  const disputed = new Set<string>();
  for (const session of subject) for (const attempt of session.attempts) {
    if (attempt.audit?.disputed && belongs(attempt)) disputed.add(attempt.id);
  }
  const seen = new Set(disputed);
  const history = subject
    .map(s => ({ ...s, attempts: s.attempts.filter(a => {
      if (!belongs(a) || !valid(a) || !ids.has(attemptFactId(a) ?? "") || seen.has(a.id)) return false;
      seen.add(a.id); return true;
    }) })).filter(s => s.attempts.length).sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
  const attempts = history.flatMap(s => s.attempts);
  const grouped = new Map<string, ReportAttempt[]>();
  for (const a of attempts) {
    const id = attemptFactId(a)!;
    const group = grouped.get(id) ?? [];
    group.push(a);
    grouped.set(id, group);
  }
  const facts = cards.map(card => {
    const recorded = (grouped.get(card.id) ?? []).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const state = progress?.facts[card.id];
    const latest = state?.latest;
    // An untimed answer still counts toward accuracy and practice coverage.
    // The scheduler's latest evidence may predate that answer, or outlive a
    // deleted history entry. Use the most recent scored result for this row.
    const last = recorded.at(-1);
    const saved = latest && { answerCorrect: latest.correct, responseMs: latest.responseMs, audit: latest };
    const useSaved = saved && !disputed.has(latest.id) && isScoredAttempt(saved) && (!last || latest.completedAt > Date.parse(last.at));
    const current = useSaved ? saved : last;
    const ms = current && hasComparableTime(current) ? current.responseMs : null;
    const correct = current ? isCorrectAttempt(current) : null;
    let status: ReportStatus = "unseen";
    if (state?.stage === "MAINTENANCE") status = "mastered";
    else if (current) status = !correct ? "practice" : ms === null ? "untimed" : ms > AUTOMATICITY_CONFIG.automaticityTargetMs ? "slow" : "fast";
    else if (state && (state.stage !== "UNASSESSED" || state.legacy?.attempts)) status = "practice";
    return { card, status, ...metrics(recorded), latestMs: ms,
      latestCorrect: correct, latestTimeout: Boolean(current && isTimeout(current)),
      lastAt: useSaved ? new Date(latest.completedAt).toISOString() : last?.at ?? null };
  });
  const counts = Object.fromEntries(Object.keys(reportLabels).map(status => [status, facts.filter(f => f.status === status).length])) as Record<ReportStatus, number>;
  // Compare adjacent, equally sized groups of up to three nonempty sessions.
  const windowSize = Math.min(3, Math.floor(history.length / 2));
  const latestAnswers = windowSize ? history.slice(-windowSize).flatMap(s => s.attempts) : [];
  const earlierAnswers = windowSize ? history.slice(-2 * windowSize, -windowSize).flatMap(s => s.attempts) : [];
  const recent = windowSize ? metrics(latestAnswers) : null;
  const previous = windowSize ? metrics(earlierAnswers) : null;
  const speedComparison = windowSize ? comparableSpeeds(earlierAnswers, latestAnswers) : null;
  return { operation, facts, counts, total: cards.length, practiced: cards.length - counts.unseen,
    sessionCount: history.length, ...metrics(attempts), recent, previous, windowSize, speedComparison };
}

type Report = ReturnType<typeof buildProgressReport>;
const seconds = (ms: number) => (ms / 1000).toFixed(2) + "s";

function focusFacts(report: Report) {
  const priority: Record<ReportStatus, number> = {
    practice: 0, slow: 1, untimed: 2, unseen: 3, fast: 4, mastered: 5,
  };
  const ranked = [...report.facts].sort((a, b) =>
    priority[a.status] - priority[b.status] ||
    (a.accuracy ?? 100) - (b.accuracy ?? 100) ||
    (b.latestMs ?? 0) - (a.latestMs ?? 0) ||
    (a.lastAt ?? "").localeCompare(b.lastAt ?? ""));
  const first = ranked[0].status;
  const review = priority[first] <= priority.untimed;
  const candidates = ranked.filter(f => review ? priority[f.status] <= priority.untimed : f.status === first);
  // New learners get a small, mixed starting set rather than a skip-count
  // sequence. Keep the two orientations of a fact independent.
  const cards: FactCard[] = [];
  while (cards.length < 3 && candidates.length) {
    const varied = first === "unseen" ? candidates.findIndex(({ card }) => cards.every(other =>
      Math.abs(card.a - other.a) > 1 && card.b !== other.b &&
      !(card.a === card.b && other.a === other.b) && answerFor(card) !== answerFor(other))) : 0;
    cards.push(candidates.splice(Math.max(0, varied), 1)[0].card);
  }
  const count = cards.length;
  const noun = count === 1 ? "fact" : "facts";
  if (review) return {
    cards, title: first === "practice" ? "Try again" : first === "slow" ? "Build your speed" : "Check your speed",
    detail: first === "untimed" ? "Try again to get a clear response time." : "Aim for accuracy first, then work on speed.",
    showFacts: true,
  };
  if (first === "unseen") return { cards, title: `Try ${count} new ${noun}`,
    detail: "Say each answer aloud when the question appears.", showFacts: true };
  // Avoid showing verification prompts immediately before testing recall.
  return { cards, title: first === "mastered" ? "Keep your skills sharp" : "Check your recall",
    detail: `Come back to ${count} familiar ${noun} on another day.`, showFacts: false };
}

export function progressInsights(report: Report) {
  const { previous, recent, windowSize, speedComparison } = report;
  const recentNoun = windowSize === 1 ? "round" : `${windowSize} rounds`;
  const enough = previous && recent && previous.count >= 5 && recent.count >= 5;
  const accuracy = enough ? {
    title: `${recent.accuracy!.toFixed(0)}% correct`,
    detail: `Latest ${recentNoun}, compared with ${previous.accuracy!.toFixed(0)}% in the previous ${recentNoun}.`,
  } : report.count ? {
    title: `${report.correct} of ${report.count} correct`,
    detail: report.count === 1 ? "You’ve made a start. Keep going!" : report.sessionCount === 1 ? "In your first saved round." : `Across your saved ${reportOperations[report.operation].toLowerCase()} rounds.`,
  } : {
    title: "Ready to start",
    detail: `Your next scored ${reportOperations[report.operation].toLowerCase()} round will show up here.`,
  };
  const speed = speedComparison ? {
    title: `${seconds(speedComparison.recentMs)} average`,
    detail: `Latest ${recentNoun}. You averaged ${seconds(speedComparison.previousMs)} on the same ${speedComparison.count} facts before.`,
  } : report.averageMs !== null ? {
    title: report.timedCorrect === 1 ? seconds(report.averageMs) : `${seconds(report.averageMs)} average`,
    detail: report.timedCorrect === 1 ? "One timed, correct answer so far." : `Across ${report.timedCorrect} timed, correct answers.`,
  } : {
    title: "Accuracy first",
    detail: "Your speed appears after a timed, correct answer.",
  };
  return { accuracy, speed, focus: focusFacts(report) };
}

export function progressNarrative(report: ReturnType<typeof buildProgressReport>, name: string): string[] {
  const { counts, total, practiced, sessionCount, recent, previous, windowSize } = report;
  const subject = reportOperations[report.operation].toLowerCase();
  const opening = `${name}, here’s how your ${subject} practice is going. ${sessionCount
    ? `You answered ${report.correct} of ${report.count} questions correctly across ${sessionCount} saved ${sessionCount === 1 ? "session" : "sessions"}.`
    : "You have no scored answers in your saved history for this operation yet, so we cannot describe a performance trend."} You’ve practiced ${practiced} of ${total} facts and mastered ${counts.mastered}.${counts.fast ? ` You answered ${counts.fast} more within 1.50 seconds. Check them again on later days to earn mastery.` : ""} You can take a few facts at a time and build from there.`;
  let trend = "After you have two sessions with scored answers, this report can compare your recent accuracy and response times. For now, use the individual facts below to find a comfortable starting point.";
  if (recent && previous) {
    const delta = recent.accuracy! - previous.accuracy!;
    const direction = Math.abs(delta) < 0.5 ? "stayed about the same" : delta > 0 ? "increased" : "decreased";
    trend = `Comparing your latest ${windowSize === 1 ? "session" : `${windowSize} sessions`} with the previous ${windowSize === 1 ? "one" : windowSize}, accuracy ${direction}, from ${previous.accuracy!.toFixed(0)}% to ${recent.accuracy!.toFixed(0)}%.`;
    const comparison = report.speedComparison;
    if (comparison) trend += ` For the ${comparison.count} facts you got right with reliable timing in both groups, your average changed from ${seconds(comparison.previousMs)} to ${seconds(comparison.recentMs)}. Each fact counts once.`;
    trend += " Accuracy can change with the difficulty of the facts in each round.";
  }
  const next = counts.practice > 0 ? "Start with the facts marked Needs practice. Try saying the answer aloud before checking it."
    : counts.slow > 0 ? "You already know the answers to the facts marked Building speed. Give those another try."
    : counts.untimed > 0 ? "Give the facts without a reliable time another try. Your correct answers still count toward accuracy."
    : counts.unseen > 0 ? "Next, try a few facts you haven’t seen and come back to familiar ones on another day."
      : "Next, keep returning for spaced reviews to help these answers stay familiar.";
  return [opening, trend, `${next} Aim for a correct answer first, then try to start saying it within ${(AUTOMATICITY_CONFIG.automaticityTargetMs / 1000).toFixed(1)} seconds. You earn mastery by remembering the answer quickly on several different days. Mistakes help you choose what to practice next. Short, regular rounds give you another chance to build confidence.`];
}
