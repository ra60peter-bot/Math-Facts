"use client";

import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { accessRequest } from "../lib/access-client";
import type { CloudSession } from "../lib/cloud-progress";
import type { ReportProgress } from "../lib/progress-report";
import type { SessionPage } from "../lib/session-pages";
import { HistoryProgress } from "./history-progress";

type ManagedStudent = { id: string; name: string; createdAt: string; sessionCount: number };
type StudentHistory = SessionPage & { reportProgress: ReportProgress | null };
type RenderSessions = (sessions: CloudSession[]) => ReactNode;

function RequestError({ message, retry }: { message: string; retry: () => void }) {
  return <p role="alert" className="notice">{message} <button className="text-button" onClick={retry}>Try again</button></p>;
}

// Each panel is keyed by the selected profile. Closing or switching profiles
// cancels its reads and discards the previous student's data immediately.
export function ManagedStudents({ owner, onChanged, onMessage, renderSessions }: {
  owner: { id: string; email: string; displayName: string | null };
  onChanged: () => Promise<void>;
  onMessage: (message: string) => void;
  renderSessions: RenderSessions;
}) {
  const [students, setStudents] = useState<ManagedStudent[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const selected = students?.find(s => s.id === selectedId);
  const path = `/api/users?ownerId=${encodeURIComponent(owner.id)}`;
  useEffect(() => {
    const request = new AbortController();
    setError("");
    accessRequest(path, { signal: request.signal }).then(payload => {
      if (!request.signal.aborted) setStudents(payload.students);
    }).catch(reason => {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load students.");
    });
    return () => request.abort();
  }, [path, retry]);

  async function addStudent(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await accessRequest("/api/students", { method: "POST", body: JSON.stringify({ name, ownerId: owner.id }) });
      onMessage(`${name} was added to ${owner.email}.`);
      await onChanged();
    } catch (reason) {
      onMessage(reason instanceof Error ? reason.message : "The student could not be added.");
    } finally { setSaving(false); }
  }

  async function deleteStudent(student: ManagedStudent) {
    if (saving || !window.confirm(`Delete ${student.name}? Their history and progress will be kept for 30 days. You can restore them from Recently deleted.`)) return;
    setSaving(true);
    try {
      await accessRequest(`/api/students/${student.id}`, { method: "DELETE" });
      onMessage(`${student.name} was moved to Recently deleted. You have 30 days to restore the student.`);
      await onChanged();
    } catch (reason) {
      onMessage(reason instanceof Error ? reason.message : "The student could not be deleted.");
    } finally { setSaving(false); }
  }

  return <section className="user-history">
    <h2>{owner.displayName || owner.email} students</h2>
    <form className="form-row" onSubmit={addStudent}>
      <label>Student name<input type="text" required maxLength={60} value={name} onChange={event => setName(event.target.value)} /></label>
      <button className="button primary" disabled={saving}>Add student</button>
    </form>
    {error ? <RequestError message={error} retry={() => setRetry(value => value + 1)} />
      : !students ? <p role="status">Loading students…</p>
      : !students.length ? <p className="empty">No students yet.</p>
      : <div className="table-scroll"><table className="history-table">
        <thead><tr><th>Student</th><th>Added</th><th>Sessions</th><th>Actions</th></tr></thead>
        <tbody>{students.map(student => <tr key={student.id}>
          <td><strong>{student.name}</strong></td><td>{new Date(student.createdAt).toLocaleDateString()}</td><td>{student.sessionCount}</td>
          <td><div className="table-actions">
            <button className="button secondary" aria-expanded={selectedId === student.id} onClick={() => setSelectedId(selectedId === student.id ? "" : student.id)}>{selectedId === student.id ? "Close history" : "View history"}</button>
            <button className="button danger" disabled={saving} onClick={() => void deleteStudent(student)}>Delete student</button>
          </div></td>
        </tr>)}</tbody>
      </table></div>}
    {selected && <div className="user-history">
      <h2>{selected.name} history</h2>
      <ManagedHistory key={selected.id} name={selected.name} renderSessions={renderSessions} path={`${path}&studentId=${encodeURIComponent(selected.id)}`} />
    </div>}
  </section>;
}

function ManagedHistory({ path, name, renderSessions }: { path: string; name: string; renderSessions: RenderSessions }) {
  const [history, setHistory] = useState<StudentHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [fullReport, setFullReport] = useState(false);
  const cursor = history?.nextCursor;
  useEffect(() => {
    if (!loading || cursor === null) return;
    const request = new AbortController();
    const url = cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path;
    accessRequest(url, { signal: request.signal }).then((page: StudentHistory) => {
      if (request.signal.aborted) return;
      setHistory(previous => previous
        ? { ...previous, sessions: [...previous.sessions, ...page.sessions], nextCursor: page.nextCursor }
        : page);
      setLoading(fullReport && !!page.nextCursor);
    }).catch(reason => {
      if (request.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : "Could not load history.");
      setLoading(false);
    });
    return () => request.abort();
  }, [path, cursor, loading, fullReport]);

  function loadMore() { setError(""); setLoading(true); }
  const status = error
    ? <RequestError message={error} retry={loadMore} />
    : <p role="status">Loading {fullReport ? "full progress report" : "history"}…</p>;
  if (!history) return status;
  return <HistoryProgress name={name} sessions={history.sessions} progress={history.reportProgress}
    onOpenReport={() => { if (cursor) { setFullReport(true); loadMore(); } }}
    reportPlaceholder={cursor ? status : null}>
    {renderSessions(history.sessions)}
    {cursor && (loading || error ? status : <button className="button secondary" onClick={loadMore}>Show older sessions</button>)}
  </HistoryProgress>;
}
