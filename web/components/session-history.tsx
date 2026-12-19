import { Fragment, useId, useState } from "react";
import type { CloudSession as SavedSession } from "../lib/cloud-progress";
import { operationLabel } from "../lib/practice-display";
import { hasComparableTime, isCorrectAttempt, isTimeout, practiceMetrics, responseSeconds } from "../lib/practice-metrics";
import { HistorySort, historyResult, sortHistoryAttempts } from "../lib/history-sort";

export function SessionHistory({ sessions, detailedDates = false, onDelete, initiallyExpanded = false }: { sessions: SavedSession[]; detailedDates?: boolean; onDelete?: (id: string) => Promise<void>; initiallyExpanded?: boolean }) {
  const [sessionSorts, setSessionSorts] = useState<Record<string, HistorySort>>({});
  const [expandedId, setExpandedId] = useState<string | null>(initiallyExpanded ? sessions[0]?.id ?? null : null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");
  async function deleteSession(id: string) {
    if (!onDelete || deletingId) return;
    setDeletingId(id);
    setDeleteError("");
    try { await onDelete(id); setConfirmId(null); }
    catch (error) { setDeleteError(error instanceof Error ? error.message : "Could not delete session."); }
    finally { setDeletingId(null); }
  }
  const historyId = useId();
  if (sessions.length === 0) return <p className="empty">No sessions yet.</p>;
  return <>
    <p className="muted">Select a session to see each question and response time.</p>
    {deleteError && <p className="notice" role="alert">{deleteError}</p>}
    <div className="table-scroll"><table className="history-table"><thead><tr><th>When</th><th>Operation</th><th>Questions</th><th>Accuracy</th><th>Spoken average</th><th>Details</th></tr></thead><tbody>{sessions.map((session) => {
      const metrics = practiceMetrics(session.attempts);
      const correct = metrics.correct, averageMs = metrics.averageMs;
      const expanded = expandedId === session.id;
      const detailsId = `${historyId}-${session.id}`;
      const sort = sessionSorts[session.id] ?? "question";
      const setSort = (value: HistorySort) => setSessionSorts((current) => ({ ...current, [session.id]: value }));
      const toggle = () => setExpandedId(expanded ? null : session.id);
      const date = detailedDates ? new Date(session.endedAt).toLocaleString() : new Date(session.endedAt).toLocaleDateString();
      return <Fragment key={session.id}>
        <tr className={`session-row ${expanded ? "expanded" : ""}`} onClick={toggle}>
          <td>{date}</td><td>{operationLabel(session.operation)}</td><td>{metrics.scored.length}</td>
          <td>{metrics.scored.length ? `${Math.round((correct / metrics.scored.length) * 100)}%` : "-"}</td>
          <td>{averageMs !== null ? `${(averageMs / 1000).toFixed(2)}s` : "-"}</td>
          <td><div className="table-actions"><button className="button secondary" aria-expanded={expanded} aria-controls={detailsId} aria-label={`${expanded ? "Hide" : "View"} questions for ${operationLabel(session.operation)} on ${date}`} onClick={(event) => { event.stopPropagation(); toggle(); }}>{expanded ? "Hide questions" : "View questions"}</button>
            {onDelete && <button className="button danger" disabled={Boolean(deletingId)} aria-label={`Delete session from ${date}`} onClick={(event) => { event.stopPropagation(); setConfirmId(session.id); setDeleteError(""); }}>Delete</button>}
          </div></td>
        </tr>
        {confirmId === session.id && <tr><td colSpan={6}>
          <p>Delete this session and all its question results? This cannot be undone. Student mastery and review scheduling will stay unchanged.</p>
          <div className="table-actions">
            <button className="button secondary" disabled={Boolean(deletingId)} onClick={() => setConfirmId(null)}>Cancel</button>
            <button className="button danger" disabled={Boolean(deletingId)} onClick={() => void deleteSession(session.id)}>{deletingId === session.id ? "Deleting…" : "Confirm delete"}</button>
          </div>
        </td></tr>}
        {expanded && <tr><td colSpan={6} className="session-details"><section id={detailsId} aria-label={`Questions from ${date}`}>
          <h2>Question results</h2>
          {session.attempts.length > 0 && <p className="muted" aria-live="polite">{sort === "result" ? "Wrong answers first, then slow correct answers, then correct answers at or under 1.5 seconds. Each group is ordered slowest to fastest." : "In question order. Select Result to show wrong answers first, then slow answers, then correct answers."}</p>}
          {session.attempts.length === 0 ? <p className="muted">No question results were recorded.</p> : <table className="history-table attempt-table">
            <thead><tr><th scope="col" aria-sort={sort === "question" ? "ascending" : "none"}><button className="history-sort" onClick={() => setSort("question")} aria-label="Sort by question order"># {sort === "question" ? "↑" : "↕"}</button></th><th scope="col">Question</th><th scope="col">Answer heard</th><th scope="col">Response time</th><th scope="col" aria-sort={sort === "result" ? "other" : "none"}><button className="history-sort" onClick={() => setSort("result")}>Result {sort === "result" ? "↓" : "↕"}</button></th></tr></thead>
            <tbody>{sortHistoryAttempts(session.attempts, sort).map(({ attempt, questionNumber }) => {
              const unscored = attempt.audit?.unrecognized || attempt.audit?.disputed;
              const hasTime = hasComparableTime(attempt) || (unscored && !attempt.audit?.retry && attempt.audit?.timingReliable !== false && attempt.responseMs > 0);
              const timedOut = isTimeout(attempt);
              const result = historyResult(attempt);
              return <tr key={attempt.id}>
                <td>{questionNumber}</td><td>{attempt.fact}</td><td className="answer-heard">{attempt.heard?.trim() || "No answer recorded"}</td><td>{timedOut ? "Time ran out" : hasTime ? `${responseSeconds(attempt.responseMs)}s` : attempt.audit?.retry ? "Retry · untimed" : "—"}</td>
                <td><span className={`attempt-result ${result}`}>{attempt.audit?.unrecognized ? "Unscored · answer unclear" : attempt.audit?.disputed ? "Unscored · recognition disputed" : result === "unscored" ? "Unscored" : !isCorrectAttempt(attempt) ? "Wrong" : !hasTime ? "Correct · unverified speed" : result === "slow" ? "Correct · building speed" : "Correct"}</span></td>
              </tr>;
            })}</tbody>
          </table>}
        </section></td></tr>}
      </Fragment>;
    })}</tbody></table></div>
  </>;
}
