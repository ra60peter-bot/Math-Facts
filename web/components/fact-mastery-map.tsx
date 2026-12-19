"use client";
import { useState } from "react";
import type { FactCard } from "../lib/cards";
import { factLabel, reportLabels, type buildProgressReport, type ReportStatus } from "../lib/progress-report";

const symbols: Record<ReportStatus, string> = { unseen: "○", practice: "↻", slow: "◷", fast: "ϟ", untimed: "✓", mastered: "★" };
type Report = ReturnType<typeof buildProgressReport>;
export function FactMasteryMap({ report, onPractice }: { report: Report; onPractice?: (card: FactCard) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const columns = [...new Set(report.facts.map(f => f.card.a))];
  const rows = [...new Set(report.facts.map(f => f.card.b))];
  const facts = new Map(report.facts.map(f => [f.card.id, f]));
  const detail = selected ? facts.get(selected) : null;
  return <section className="fact-map" aria-label="Fact mastery map">
    <h3>Your fact mastery map</h3><p className="muted">One square, one fact. Select a square to see your progress. Top numbers come first; side numbers come second.</p>
    <ul className="fact-map-legend">{(Object.keys(reportLabels) as ReportStatus[]).map(status => <li key={status} data-status={status}><span aria-hidden="true">{symbols[status]}</span> {reportLabels[status]} <strong>{report.counts[status]}</strong></li>)}</ul>
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable fact mastery map"><table className="fact-map-table"><caption className="sr-only">Each ordered fact has its own status. Top numbers are the first operand.</caption><thead><tr><th scope="col"><span aria-hidden="true">{report.operation === "mul" ? "×" : report.operation === "add" ? "+" : "−"}</span></th>{columns.map(a => <th scope="col" key={a}>{a}</th>)}</tr></thead><tbody>{rows.map(b => <tr key={b}><th scope="row">{b}</th>{columns.map(a => {
      const fact = facts.get(`${report.operation}-${a}-${b}`);
      return <td key={a}>{fact ? <button data-status={fact.status} aria-pressed={selected === fact.card.id} aria-label={`${factLabel(fact.card)}: ${reportLabels[fact.status]}`} onClick={() => setSelected(fact.card.id)}><span aria-hidden="true">{symbols[fact.status]}</span></button> : <span className="fact-map-unused" aria-label="Not in this fact set">—</span>}</td>;
    })}</tr>)}</tbody></table></div>
    <div className="fact-map-detail" aria-live="polite">{detail ? <><div><strong>{factLabel(detail.card)}</strong><span className="fact-report-status" data-status={detail.status}>{symbols[detail.status]} {reportLabels[detail.status]}</span><p>{detail.count} recorded tries{detail.averageMs !== null ? ` · ${(detail.averageMs / 1000).toFixed(2)}s correct-answer average` : ""}</p></div>{onPractice && <button className="button secondary" onClick={() => onPractice(detail.card)}>Practice this fact →</button>}</> : <p>Select a fact above. Mastery is confirmed on later spaced checks, not by one fast answer.</p>}</div>
  </section>;
}
