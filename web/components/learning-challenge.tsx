"use client";

import { useEffect, useMemo, useState } from "react";
import type { AutomaticProgress } from "../lib/automaticity";
import { AUTOMATICITY_CONFIG as C } from "../lib/automaticity-config";
import type { FactCard } from "../lib/cards";
import { dailyChallenge } from "../lib/daily-challenge";
import type { Operation } from "../lib/learning";

type ChallengeProps = {
  progress: AutomaticProgress | null;
  operation: Operation;
  disabled?: boolean;
  onStart: (cards: FactCard[], challengeKey: string) => void;
};

export function LearningChallenge({ progress, operation, disabled, onStart }: ChallengeProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const plan = useMemo(() => progress && (!progress.session || progress.session.status === "ended")
    ? dailyChallenge(progress, operation, now) : null, [now, operation, progress]);
  if (!plan || !progress) return null;
  const { mix, completed } = plan;
  const description = [
    mix.check && mix.check + (mix.check === 1 ? " recall check" : " recall checks"),
    mix.practice && mix.practice + " to strengthen",
    mix.new && mix.new + " new",
    mix.review && mix.review + " to review",
  ].filter(Boolean).join(" · ");
  function begin() {
    if (disabled || !progress) return;
    // The screen may have been left open overnight on a sleeping device.
    const current = dailyChallenge(progress, operation, Date.now());
    onStart(current.cards, current.key);
  }
  return <section className="learning-challenge" aria-label="Daily challenge">
    <span className="challenge-mark" aria-hidden="true">{completed ? "✓" : "✦"}</span>
    <div className="challenge-copy">
      <strong>{completed ? "Daily challenge complete" : "Today’s challenge"}</strong>
      <span>{C.dailyChallengeQuestions} questions · {description}</span>
    </div>
    <button type="button" className="challenge-button" onClick={begin} disabled={disabled}>
      {completed ? "Play again" : "Try challenge"} <span aria-hidden="true">→</span>
    </button>
  </section>;
}

export function ChallengeResult({ progress }: { progress: AutomaticProgress | null }) {
  const session = progress?.session;
  if (!session?.challengeKey || session.status !== "ended") return null;
  const complete = session.gradedCount === C.dailyChallengeQuestions;
  return <p className="challenge-result"><span aria-hidden="true">{complete ? "★" : "✦"}</span>
    {complete ? "Daily challenge complete!" : "Daily challenge · " + session.gradedCount + " of " + C.dailyChallengeQuestions + " answered"}
  </p>;
}
