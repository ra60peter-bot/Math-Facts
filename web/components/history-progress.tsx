"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import type { FactCard } from "../lib/cards";
import { getProgressSummary, type AutomaticProgress } from "../lib/automaticity";
import { makeCards } from "../lib/cards";
import { MasteryProgress } from "./mastery-progress";
import { FactMasteryMap } from "./fact-mastery-map";
import type { Operation } from "../lib/learning";
import { responseSeconds } from "../lib/practice-metrics";
import { buildProgressReport, factLabel, progressInsights, progressNarrative, reportLabels, reportOperations, type ReportSession, type ReportStatus, type ReportProgress } from "../lib/progress-report";

export function HistoryProgress({ name, sessions, progress, children, initialTab = "sessions", initialOperation, onPractice: practiceOne, onPracticeFacts, practicePaused, achievements, onOpenReport, reportPlaceholder }: {
  name: string; sessions: ReportSession[]; progress?: ReportProgress | null; children: ReactNode; initialTab?: "sessions" | "report"; onPractice?: (card: FactCard) => void;
  onPracticeFacts?: (cards: FactCard[]) => void; practicePaused?: boolean;
  achievements?: (operation: Operation) => ReactNode;
  initialOperation?: Operation; onOpenReport?: () => void; reportPlaceholder?: ReactNode;
}) {
  const [tab, setTab] = useState<"sessions" | "report">(initialTab);
  const [operation, setOperation] = useState<Operation>(() => initialOperation ?? [...sessions].sort((a,b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))[0]?.operation ?? "add");
  const [filter, setFilter] = useState<ReportStatus | "all">("all");
  const id = useId();
  function selectTab(next: "sessions" | "report") {
    setTab(next);
    if (next === "report") onOpenReport?.();
  }
  const pending = tab !== "report" || reportPlaceholder != null;
  const report = useMemo(() => pending ? null : buildProgressReport(operation, sessions, progress), [pending, operation, sessions, progress]);
  const insights = useMemo(() => report ? progressInsights(report) : null, [report]);
  const onPractice = practicePaused ? undefined : practiceOne;
  const wholeProgress = useMemo(() => !pending && progress && "events" in progress
    ? getProgressSummary(progress as AutomaticProgress, makeCards(operation)) : null, [pending, progress, operation]);
  const rows = report?.facts.filter(f => filter === "all" || f.status === filter) ?? [];
  return <section className="history-progress" aria-label={`${name} history and progress`}>
    <div className="history-tabs" role="tablist" aria-label="History views">
      {(["sessions", "report"] as const).map(value => <button key={value} id={`${id}-${value}-tab`} role="tab" aria-selected={tab === value} aria-controls={`${id}-${value}`} tabIndex={tab === value ? 0 : -1}
        onClick={() => selectTab(value)} onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "sessions" : event.key === "End" ? "report" : tab === "sessions" ? "report" : "sessions";
          selectTab(next); document.getElementById(`${id}-${next}-tab`)?.focus();
        }}>{value === "sessions" ? "Sessions" : "Progress report"}</button>)}
    </div>
    <div id={`${id}-sessions`} role="tabpanel" aria-labelledby={`${id}-sessions-tab`} hidden={tab !== "sessions"}>{children}</div>
    <div id={`${id}-report`} role="tabpanel" aria-labelledby={`${id}-report-tab`} hidden={tab !== "report"}>
      {!report || !insights ? (tab === "report" ? reportPlaceholder : null) : <>
      <div className="report-heading"><div><h2>{name}’s progress report</h2></div>
        <label>Operation<select value={operation} onChange={e => { setOperation(e.target.value as Operation); setFilter("all"); }}>{(Object.keys(reportOperations) as Operation[]).map(op => <option key={op} value={op}>{reportOperations[op]}</option>)}</select></label></div>
      <section className="report-insights" aria-labelledby={`${id}-insights`}>
        <h3 id={`${id}-insights`}>How you’re doing</h3>
        <div className="report-insight-pair">
          <div><h4>Accuracy</h4><strong>{insights.accuracy.title}</strong><p>{insights.accuracy.detail}</p></div>
          <div><h4>Speed on correct answers</h4><strong>{insights.speed.title}</strong><p>{insights.speed.detail}</p></div>
        </div>
        <div className="report-focus">
          <div>
            <h4>{insights.focus.title}</h4>
            {insights.focus.showFacts && <ul aria-label="Suggested facts">{insights.focus.cards.map(card => <li key={card.id}>{factLabel(card)}</li>)}</ul>}
            <p>{insights.focus.detail}</p>
          </div>
          {practicePaused ? <p className="report-paused-note">Finish your open round in Practice before starting a new one.</p>
            : onPracticeFacts && <button className="button primary" onClick={() => onPracticeFacts(insights.focus.cards)}>
              {insights.focus.cards.length === 1 ? "Practice this fact" : "Practice these facts"} <span aria-hidden="true">→</span>
            </button>}
        </div>
      </section>
      {wholeProgress && <MasteryProgress score={wholeProgress.score} subject={reportOperations[operation]} studentName={name} factCount={report.total} assessedCount={wholeProgress.assessed}/>}
      <FactMasteryMap key={operation} report={report} onPractice={onPractice}/>
      {achievements?.(operation)}
      <details className="report-more" key={`summary-${operation}`}><summary>Full progress summary</summary>
      <dl className="report-stats">
        <div><dt>Facts practiced</dt><dd>{report.practiced}<small> / {report.total}</small></dd></div>
        <div><dt>Mastered</dt><dd>{report.counts.mastered}<small> / {report.total}</small></dd></div>
        <div><dt>History accuracy</dt><dd>{report.accuracy === null ? "—" : `${report.accuracy.toFixed(0)}%`}</dd></div>
        <div><dt>Correct-answer average</dt><dd>{report.averageMs === null ? "—" : `${(report.averageMs / 1000).toFixed(2)}s`}</dd></div>
      </dl>
      <section className="report-story" aria-label="Your progress summary">{progressNarrative(report, name).map((text,i) => <p key={i}>{text}</p>)}</section>
      </details>
        <details className="fact-details" key={`facts-${operation}`}><summary>Detailed fact history</summary>
        <div className="report-heading"><div><h3 id={`${id}-facts`}>Every fact, one step at a time</h3><p className="muted">All {report.total} {reportOperations[operation].toLowerCase()} facts, including those you haven’t tried.</p></div>
          <label>Show facts<select value={filter} onChange={e => setFilter(e.target.value as ReportStatus | "all")}><option value="all">All facts ({report.total})</option>{(Object.keys(reportLabels) as ReportStatus[]).map(status => <option key={status} value={status}>{reportLabels[status]} ({report.counts[status]})</option>)}</select></label></div>
        <p className="report-note">Fast means starting a correct answer within 1.5 seconds. To earn mastery, do that on several different days. Recorded tries, accuracy, and averages use the sessions in History. Saved mastery and latest performance remain when history is deleted.</p>
        <div className="table-scroll" role="region" tabIndex={0} aria-labelledby={`${id}-facts`}><table className="history-table report-table"><caption className="sr-only">{reportOperations[operation]} fact progress for {name}</caption><thead><tr><th scope="col">Fact</th><th scope="col">Status</th><th scope="col">Latest result</th><th scope="col">Recorded tries</th><th scope="col">Accuracy</th><th scope="col">Correct-answer average</th>{onPractice && <th scope="col"><span className="sr-only">Practice</span></th>}</tr></thead>
          <tbody>{rows.map(f => <tr key={f.card.id}><th scope="row">{factLabel(f.card)}</th><td><span className="fact-report-status" data-status={f.status}>{reportLabels[f.status]}</span></td>
            <td>{f.latestCorrect === null ? "—" : f.latestTimeout ? "Wrong · time ran out" : <>{f.latestCorrect ? "Correct" : "Wrong / assisted"} · {f.latestMs === null ? "Untimed" : `${responseSeconds(f.latestMs)}s`}</>}</td>
            <td>{f.count}</td><td>{f.accuracy === null ? "—" : `${f.accuracy.toFixed(0)}%`}</td><td>{f.averageMs === null ? "—" : `${(f.averageMs / 1000).toFixed(2)}s`}</td>{onPractice && <td><button className="text-button" aria-label={`Practice ${factLabel(f.card)}`} onClick={() => onPractice(f.card)}>Practice →</button></td>}</tr>)}</tbody></table></div>
        {rows.length === 0 && <p className="empty">No facts in this category yet.</p>}
        </details>
      </>}
    </div>
  </section>;
}
