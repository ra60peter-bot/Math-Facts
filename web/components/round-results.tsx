import type { CloudSession } from "../lib/cloud-progress";
import type { PracticePreferences } from "../lib/practice-preferences";
import type { CelebrationChoice } from "../lib/celebration";
import type { AutomaticProgress } from "../lib/automaticity";
import { practiceMetrics } from "../lib/practice-metrics";
import { RoundHighlights } from "./round-highlights";
import { ChallengeResult } from "./learning-challenge";
import { StudentAvatar } from "./student-avatar";
import { SessionHistory } from "./session-history";
import { SessionCelebration } from "./session-celebration";

type ResultsProps = {
  session: CloudSession;
  progress: AutomaticProgress | null;
  studentId: string;
  studentName: string;
  preferences: PracticePreferences;
  celebrating: CelebrationChoice | null;
  dismissCelebration: () => void;
  notice: string;
  syncMessage: string;
  connected: boolean;
  retrySync: () => void;
  canRepeat: boolean;
  nextFive?: () => void;
  repeat: () => void;
  choose: () => void;
  history: () => void;
};

function Stat({ label, value }: { label: string; value: string }) { return <div className="stat"><strong>{value}</strong><span className="muted">{label}</span></div>; }

export function RoundResults({ session, progress, studentId, studentName, preferences, celebrating, dismissCelebration,
  notice, syncMessage, connected, retrySync, canRepeat, nextFive, repeat, choose, history }: ResultsProps) {
  const { scored, timed, timeouts, correct, averageMs } = practiceMetrics(session.attempts);
  return <div className="setup round-results">
    {celebrating && <SessionCelebration choice={celebrating} onFinished={dismissCelebration}
      sound={preferences.celebrationSound} motion={preferences.motion} />}
    <p className="eyebrow">Practice counts</p>
    <h1>Nice work showing up.</h1>
    <ChallengeResult progress={progress}/>
    {notice && <p className="notice">{notice}</p>}
    <p className="muted" role="status">
      {syncMessage || (connected ? "Your round is synced." : "Your round is saved on this device.")}
      {connected && syncMessage && syncMessage !== "Saving your round…" &&
        <button className="text-button" onClick={retrySync}>Retry sync</button>}
    </p>
    <div className="stats">
      <Stat label="Correct answers" value={`${correct} / ${scored.length}`}/>
      <Stat label="Questions" value={String(scored.length)}/>
      <Stat label="Spoken response average" value={averageMs === null ? "—" : `${(averageMs / 1000).toFixed(2)}s`}/>
    </div>
    <div className="form-row">
      {nextFive && <button className="button primary" onClick={nextFive} disabled={!canRepeat}>Next Toughest 5 →</button>}
      <button className={nextFive ? "button secondary" : "button primary"} onClick={repeat} disabled={!canRepeat}>Repeat this round →</button>
      <button className="button secondary" onClick={choose}>Choose other facts</button>
      <button className="button secondary" onClick={history}>View history</button>
    </div>
    {progress && <RoundHighlights progress={progress} sessionId={session.id}/>}
    <div className="round-reward-avatar">
      <StudentAvatar key={studentId} studentId={studentId} name={studentName} progress={progress} editable/>
    </div>
    <p className="fine-print">
      Average based on {timed.length} timed spoken {timed.length === 1 ? "answer" : "answers"}.{" "}
      {timeouts > 0 && <>{timeouts} {timeouts === 1 ? "timeout" : "timeouts"}. Timeouts count as wrong and stay out of the average. </>}
      Retries, disputed recognition, and uncertain timing do not earn speed or mastery credit.
    </p>
    <details className="result-detail-panel">
      <summary>See every answer</summary>
      <SessionHistory sessions={[session]} initiallyExpanded/>
    </details>
  </div>;
}
