"use client";

import { useMemo } from "react";
import { achievementProgress } from "../lib/achievements";
import type { Operation } from "../lib/learning";
import type { ReportSession } from "../lib/progress-report";

// Small line illustrations share the same view box and stroke in both themes.
const paths: Record<string, string> = {
  lightning: "M14 2 4.5 13H11l-1 9 9.5-12.5H13z",
  memory: "M6 5.5A9 9 0 1 1 3 12M6 2v4H2M12 7v5l3 2",
  "personal-best": "M3 18 10 11l4 4 7-9m-6 0h6v6M3 22h18",
  comeback: "M4 11c0 5 2.5 9 8 9 5 0 8-3 8-8V5m-4 4 4-4 3 4M1 14l3-3 3 3",
  table: "M4 4h16v16H4zM4 10h16M10 4v16m3-1 2 2 3-4",
  consistency: "M4 5h16v16H4zM4 9h16M8 3v4m8-4v4m-8 8 3 3 5-6",
  champion: "M7 3h10v5a5 5 0 1 1-10 0zM7 5H3q0 6 5 6m9-6h4q0 6-5 6M12 14v5m-4 2h8",
};

type Props = {
  operation: Operation;
  sessions: ReportSession[];
  progress?: Parameters<typeof achievementProgress>[2];
};

export function Achievements({ operation, sessions, progress }: Props) {
  const badges = useMemo(() => achievementProgress(operation, sessions, progress), [operation, sessions, progress]);
  const earned = badges.filter(b => b.earned);
  return <section className="learning-achievements" aria-label="Achievements">
    <div className="achievements-heading">
      <h3>Achievements</h3>
      <span>{earned.length} of {badges.length} earned</span>
    </div>
    <ul className="achievement-badges">
      {badges.map(b => <li key={b.id} data-earned={b.earned}>
        <span className="achievement-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d={paths[b.id]} />
          </svg>
          {b.earned && <span>✓</span>}
        </span>
        <span><strong>{b.title}</strong><span className="achievement-progress">{b.earned ? "Earned" : b.detail}</span></span>
      </li>)}
    </ul>
    <details>
      <summary>How to earn these achievements</summary>
      <dl>
        {badges.map(b => <div key={b.id}><dt>{b.title}</dt><dd>{b.goal} {b.earned && <strong>✓ {b.detail}</strong>}</dd></div>)}
      </dl>
      <p>Achievements use this subject’s saved rounds and mastery checks. You can practice on any days you like.</p>
    </details>
  </section>;
}
