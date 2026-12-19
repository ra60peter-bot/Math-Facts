import { useContext } from "react";
import Link from "next/link";
import { ProfileContext } from "./profile-gate";
import { BrandLogo } from "./brand-logo";
import { StudentAvatar } from "./student-avatar";
import { CurrentUser } from "./current-user";
import { hasSupabaseConfig, supabaseBrowser } from "../lib/supabase-browser";
import type { AutomaticProgress } from "../lib/automaticity";

export type View = "practice" | "history" | "progress" | "students" | "users" | "microphone";

export function AppFrame({ children, view, onNavigate, onExit, isAdmin = false, accountName, avatarStudentId, avatarProgress, onPreferences }: { children: React.ReactNode; view: View; onNavigate: (view: View) => void; onExit: () => void; isAdmin?: boolean; accountName?: string; avatarStudentId?: string; avatarProgress?: AutomaticProgress | null; onPreferences?: () => void }) {
  const profileAccess = useContext(ProfileContext);
  async function signOut() {
    if (profileAccess.switchPerson) { profileAccess.switchPerson(); return; }
    const supabase = supabaseBrowser(); if (!supabase) return;
    await supabase.auth.signOut(); window.location.reload();
  }
  return <div className="app-shell redesign-shell">
    <a className="skip-link" href="#workspace">Skip to main content</a>
    <aside className="sidebar"><div className="sidebar-header"><Link href="/" aria-label="Auto Math Facts home" style={{textDecoration:"none",color:"inherit"}} onClick={event => { event.preventDefault(); onExit(); onNavigate("practice"); }}><BrandLogo/></Link>
      <div className="sidebar-person">{avatarStudentId && <StudentAvatar key={avatarStudentId} studentId={avatarStudentId} name={accountName ?? "Student"} progress={avatarProgress} editable/>}{accountName && <CurrentUser name={accountName} role={profileAccess.student ? "My workspace" : isAdmin ? "Admin" : "Account owner"}/>}</div></div>
      <div className="sidebar-navigation"><nav className="nav" aria-label="Main navigation">
        <button aria-current={view === "practice" ? "page" : undefined} onClick={() => { onExit(); onNavigate("practice"); }}>✦ Practice</button>
        <button aria-current={view === "progress" ? "page" : undefined} onClick={() => onNavigate("progress")}>▥ My progress</button>
        <button aria-current={view === "history" ? "page" : undefined} onClick={() => onNavigate("history")}>◷ History</button>
        {!profileAccess.student && <button aria-current={view === "students" ? "page" : undefined} onClick={() => onNavigate("students")}>Family controls</button>}
        {isAdmin && hasSupabaseConfig() && <button aria-current={view === "users" ? "page" : undefined} onClick={() => onNavigate("users")}>Admin</button>}
      </nav>{profileAccess.switchPerson && <button className="text-button switch-user" onClick={() => void signOut()}>{isAdmin ? "Sign out / Switch User" : "Switch User"}</button>}</div>
      <div className="account"><button className="text-button" onClick={onPreferences}>⚙ Sound &amp; motion</button></div>
    </aside><main id="workspace" className="main">{children}</main>
  </div>;
}
