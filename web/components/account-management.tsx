import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { accessRequest as accountRequest } from "../lib/access-client";
import { readProgress, type DeletedLocalUser, type LocalUser } from "../lib/local-profiles";
import type { AccessProfile as AccountProfile, AccessStudent } from "./profile-gate";
import { RecentlyDeleted } from "./recently-deleted";
import { ManagedStudents } from "./managed-students";
import { HistoryProgress } from "./history-progress";
import { SessionHistory } from "./session-history";

export type StudentProfile = AccessStudent & { ownerEmail?: string };
type ManagedUser = AccountProfile & { studentCount: number; sessionCount: number };

export function StudentManagement({ students, activeStudentId, accountId, onSelectStudent, onChanged }: { students: StudentProfile[]; activeStudentId: string; accountId: string; onSelectStudent: (studentId: string) => void; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState("");

  async function addStudent(event: FormEvent) {
    event.preventDefault();
    try {
      const payload = await accountRequest("/api/students", { method: "POST", body: JSON.stringify({ name, ownerId: accountId }) });
      setName("");
      setMessage(`${payload.student.name} was added.`);
      await onChanged();
      onSelectStudent(payload.student.id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The student could not be added.");
    }
  }

  async function deleteStudent(student: StudentProfile) {
    try {
      await accountRequest(`/api/students/${student.id}`, { method: "DELETE" });
      setPendingDeleteId("");
      setMessage(`${student.name} was moved to Recently deleted. Restore within 30 days to recover their history and progress.`);
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The student could not be deleted.");
    }
  }

  return <div className="users-view"><div className="topbar"><div><h1>Students</h1><p className="muted">Account owners create and remove student profiles. Students select their name before practicing.</p></div></div><section className="user-toolbar"><h2>Add student</h2><form className="form-row" onSubmit={addStudent}><label>Name<input type="text" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label><button className="button primary">Add student</button></form>{message && <p className="notice">{message}</p>}</section><section><h2>Student profiles</h2>{students.length === 0 ? <p className="empty">No students yet.</p> : <div className="table-scroll"><table className="history-table"><thead><tr><th>Student</th><th>Account</th><th>Added</th><th>Actions</th></tr></thead><tbody>{students.map((student) => <tr key={student.id}><td><strong>{student.name}</strong>{student.id === activeStudentId && <span className="role-label">Selected</span>}</td><td>{student.ownerEmail ?? "This account"}</td><td>{new Date(student.createdAt).toLocaleDateString()}</td><td><div className="table-actions">{student.id !== activeStudentId && <button className="button primary" onClick={() => onSelectStudent(student.id)}>Select</button>}{pendingDeleteId === student.id ? <><button className="button secondary" onClick={() => setPendingDeleteId("")}>Cancel</button><button className="button danger" onClick={() => void deleteStudent(student)}>Confirm delete</button></> : <button className="button danger" onClick={() => setPendingDeleteId(student.id)}>Delete</button>}</div></td></tr>)}</tbody></table></div>}</section><RecentlyDeleted refreshKey={students} onRestored={onChanged} /></div>;
}

export function LocalUserManagement({ users, deletedUsers, onRestoreUser, activeUserId, onAddUser, onDeleteUser, onSelectUser }: { users: LocalUser[]; deletedUsers: DeletedLocalUser[]; onRestoreUser: (id: string) => void; activeUserId: string; onAddUser: (name: string) => void; onDeleteUser: (userId: string) => void; onSelectUser: (userId: string) => void }) {
  const [selectedUserId, setSelectedUserId] = useState(activeUserId);
  const [pendingDeleteUserId, setPendingDeleteUserId] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const userRecords = users.map((user) => ({ user, progress: readProgress(user.id) }));
  const selectedRecord = userRecords.find((record) => record.user.id === selectedUserId) ?? userRecords[0] ?? null;

  function addUser(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (users.some((user) => user.name.toLocaleLowerCase() === trimmedName.toLocaleLowerCase())) {
      setMessage("A user with that name already exists.");
      return;
    }
    onAddUser(trimmedName);
    setName("");
    setMessage(`${trimmedName} was added.`);
  }

  function deleteUser(user: LocalUser) {
    if (users.length <= 1) {
      setMessage("At least one local user must remain.");
      return;
    }
    onDeleteUser(user.id);
    if (selectedUserId === user.id) setSelectedUserId(users.find((candidate) => candidate.id !== user.id)?.id ?? "");
    setPendingDeleteUserId("");
    setMessage(`${user.name} was moved to Recently deleted for 30 days.`);
  }

  return <div className="users-view"><div className="topbar"><div><h1>Admin</h1><p className="muted">Add learners, switch the active learner, review performance, and remove local accounts.</p></div></div><section className="user-toolbar"><h2>Add user</h2><form className="form-row" onSubmit={addUser}><label>Name<input type="text" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label><button className="button primary">Add user</button></form>{message && <p className="notice">{message}</p>}</section><section><h2>Users</h2><div className="table-scroll"><table className="history-table"><thead><tr><th>User</th><th>Added</th><th>Sessions</th><th>Last practice</th><th>Actions</th></tr></thead><tbody>{userRecords.map(({ user, progress }) => <tr key={user.id}><td><strong>{user.name}</strong>{user.id === activeUserId && <span className="role-label">Active</span>}</td><td>{user.createdAt ? new Date(user.createdAt).toLocaleDateString() : "Local profile"}</td><td>{progress.sessions.length}</td><td>{progress.sessions[0] ? new Date(progress.sessions[0].endedAt).toLocaleDateString() : "Never"}</td><td><div className="table-actions">{user.id !== activeUserId && <button className="button primary" onClick={() => onSelectUser(user.id)}>Use user</button>}<button className="button secondary" onClick={() => setSelectedUserId(user.id)}>View history</button>{pendingDeleteUserId === user.id ? <><button className="button secondary" onClick={() => setPendingDeleteUserId("")}>Cancel</button><button className="button danger" onClick={() => deleteUser(user)}>Confirm delete</button></> : <button className="button danger" disabled={users.length <= 1} onClick={() => setPendingDeleteUserId(user.id)}>Delete</button>}</div></td></tr>)}</tbody></table></div></section>{selectedRecord && <section className="user-history"><h2>{selectedRecord.user.name} history</h2><HistoryProgress key={selectedRecord.user.id} name={selectedRecord.user.name} sessions={selectedRecord.progress.sessions} progress={selectedRecord.progress.automaticity}><SessionHistory sessions={selectedRecord.progress.sessions} detailedDates /></HistoryProgress></section>}<section className="recently-deleted"><h2>Recently deleted</h2><p className="muted">Local profiles and their history can be restored for 30 days on this browser. Expired profiles are removed the next time this app opens.</p><ul className="recovery-list">{deletedUsers.map(user => <li key={user.id}><div><strong>{user.name}</strong><p className="fine-print">Restore before {new Date(Date.parse(user.deletedAt) + 30 * 86400000).toLocaleString()}</p></div><button className="button secondary" onClick={() => { try { onRestoreUser(user.id); setMessage(`${user.name} was restored with their history.`); } catch (error) { setMessage(error instanceof Error ? error.message : "Could not restore user."); } }}>Restore user</button></li>)}</ul></section></div>;
}

export function UserManagement({ currentUserId }: { currentUserId: string }) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const activeRequest = useRef<AbortController | null>(null);

  const loadUsers = useCallback(async () => {
    activeRequest.current?.abort();
    const request = activeRequest.current = new AbortController();
    setLoading(true);
    setLoadError("");
    try {
      const payload = await accountRequest("/api/users", { signal: request.signal });
      if (request.signal.aborted) return;
      const loaded = payload.users as ManagedUser[];
      setUsers(loaded);
      setSelectedUserId((current) => current && loaded.some((user) => user.id === current) ? current : "");
    } catch (error) {
      if (!request.signal.aborted) setLoadError(error instanceof Error ? error.message : "Users could not be loaded.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
    return () => activeRequest.current?.abort();
  }, [loadUsers]);

  const [sendingInvitation, setSendingInvitation] = useState(false);
  async function sendInvitation(address: string) {
    if (sendingInvitation) return;
    setSendingInvitation(true);
    try {
      const payload = await accountRequest("/api/invites", { method: "POST", body: JSON.stringify({ email: address }) });
      setMessage(payload.message ?? `A fresh setup email was sent to ${address}.`);
      setEmail("");
      await loadUsers();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The invitation could not be sent.");
    } finally { setSendingInvitation(false); }
  }
  async function invite(event: FormEvent) {
    event.preventDefault();
    await sendInvitation(email);
  }

  async function deleteUser(user: ManagedUser) {
    const confirmed = window.confirm(`Delete ${user.email}? Their students, history and progress will be kept for 30 days. You can restore this account from Recently deleted.`);
    if (!confirmed) return;
    try {
      await accountRequest(`/api/users/${user.id}`, { method: "DELETE" });
      setMessage(`${user.email} was moved to Recently deleted. You have 30 days to restore the account.`);
      await loadUsers();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The user could not be deleted.");
    }
  }

  const selectedUser = users.find((user) => user.id === selectedUserId) ?? null;

  return <div className="users-view">
    <div className="topbar"><div><h1>Admin</h1><p className="muted">Invite account owners, manage every student, and review all performance.</p></div></div>
    <section className="user-toolbar">
      <h2>Invite or resend</h2>
      <p className="muted">Existing accounts receive a fresh password setup link. Inviting a recently deleted account restores it with its students and history.</p>
      <form className="form-row" onSubmit={invite}>
        <label>Email<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <button className="button primary" disabled={sendingInvitation}>{sendingInvitation ? "Sending…" : "Send invitation / resend"}</button>
      </form>
      {message && <p className="notice" role="status">{message}</p>}
    </section>
    <section><h2>Accounts</h2>
      {loading ? <p className="empty" role="status">Loading users…</p>
        : loadError ? <p className="notice" role="alert">{loadError} <button className="text-button" onClick={() => void loadUsers()}>Try again</button></p>
        : users.length === 0 ? <p className="empty">No users found.</p>
        : <div className="table-scroll"><table className="history-table">
          <thead><tr><th>User</th><th>Status</th><th>Students</th><th>Sessions</th><th>Actions</th></tr></thead>
          <tbody>{users.map(user => <tr key={user.id}>
            <td><strong>{user.displayName || user.email}</strong>{user.role === "admin" && <span className="role-label">Admin</span>}<br /><span className="muted">{user.email}</span></td>
            <td>{user.status}</td><td>{user.studentCount}</td><td>{user.sessionCount}</td>
            <td><div className="table-actions">
              <button className="button secondary" aria-expanded={selectedUserId === user.id} onClick={() => setSelectedUserId(selectedUserId === user.id ? "" : user.id)}>{selectedUserId === user.id ? "Close students" : "Manage"}</button>
              {user.role !== "admin" && <button className="button secondary" disabled={sendingInvitation} onClick={() => void sendInvitation(user.email)}>Resend setup email</button>}
              {user.role !== "admin" && user.id !== currentUserId && <button className="button danger" onClick={() => void deleteUser(user)}>Delete user</button>}
            </div></td>
          </tr>)}</tbody>
        </table></div>}
    </section>
    {selectedUser && !loading && !loadError && <ManagedStudents key={selectedUser.id} owner={selectedUser} onChanged={loadUsers} onMessage={setMessage}
      renderSessions={sessions => <SessionHistory sessions={sessions} detailedDates />} />}
    <RecentlyDeleted refreshKey={users} onRestored={loadUsers} />
  </div>;
}
