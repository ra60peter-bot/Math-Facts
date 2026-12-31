"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CloudSession as SavedSession, CloudProgress as Persisted } from "../lib/cloud-progress";
import { AppFrame, type View } from "./app-frame";
import { StudentManagement, LocalUserManagement, UserManagement, type StudentProfile } from "./account-management";
import { SessionHistory } from "./session-history";
import { PracticeSetup } from "./practice-setup";
import { RoundResults } from "./round-results";
import { Achievements } from "./achievements";
import { useAnswerRecognition, type AnswerFeedback } from "./use-answer-recognition";
import { operationLabel, operationSymbol } from "../lib/practice-display";
import { readProgress, readVoiceMappings, progressStorageKey, voiceMappingsStorageKey, readLocalUsers,
  type DeletedLocalUser, type LocalUser, DEFAULT_LOCAL_USER, LOCAL_USERS_KEY, LOCAL_ACTIVE_USER_KEY,
  ACTIVE_STUDENT_KEY, LOCAL_DELETED_USERS_KEY, STORAGE_KEY, VOICE_MAPPINGS_KEY } from "../lib/local-profiles";
import type { AccessProfile as AccountProfile } from "./profile-gate";
import type { BrowserSpeechRecognition } from "../lib/browser-speech";
import type { User } from "@supabase/supabase-js";
import { FactCard, answerFor, makeCards } from "../lib/cards";
import { loadVoiceMappings, queueProgressWrite, rememberUploadedSessions } from "../lib/cloud-progress";
import { compactProgress } from "../lib/compact-progress";
import { PracticeSync } from "../lib/practice-sync";
import { distinctSessions } from "../lib/progress-checkpoint";
import { loadPracticeHistory, forgetHistorySession } from "../lib/practice-history";
import { AUTOMATICITY_CONFIG } from "../lib/automaticity-config";
import { createAutomaticProgress, startAutomaticSession, resumeAutomaticSession, endAutomaticSession, selectNextQuestion, presentQuestion, applyAttemptResult, beginAnswerExposure, endAnswerExposure, getProgressSummary, pauseAutomaticSession, type AutomaticProgress, type Selection } from "../lib/automaticity";
import { LocalSpeechStatus, prepareLocalSpeech } from "../lib/local-speech";
import { BrandLogo } from "./brand-logo";
import { ProfileGate, ProfileContext, type AccessStudent } from "./profile-gate";
import { accessRequest as accountRequest } from "../lib/access-client";
import { SpeechTest } from "./speech-test";
import { MicrophoneCheck } from "./microphone-check";
import { StudentAvatar } from "./student-avatar";
import { PracticeDialog } from "./practice-dialog";
import { defaultPreferences, readPreferences, PREFERENCES_KEY, microphoneConfirmed, readVoiceMode, saveVoiceMode } from "../lib/practice-preferences";
import { practiceMetrics, responseSeconds, timedCorrectFeedback } from "../lib/practice-metrics";
import { rankWorstFacts } from "../lib/worst-facts";
import { HistoryProgress } from "./history-progress";
import { CELEBRATION_MS, MUSIC_THEMES, VISUAL_THEMES, chooseCelebration, prepareCelebrationAudio, shouldCelebrate, type CelebrationChoice } from "../lib/celebration";
import { prepareNumberSpeech } from "../lib/number-speech";
import { needsPersistentNumberAudio, prepareSafariNumberAudio, releaseSafariNumberAudio } from "../lib/safari-number-audio";
import { CardState, Operation, defaultState, updateCardState } from "../lib/learning";
import { hasSupabaseConfig, supabaseBrowser } from "../lib/supabase-browser";

type Phase = "setup" | "practice" | "results" | "mic-check";
type PendingWrong = { card: FactCard; transcript: string; attemptId: string; previousState?: CardState };
type Challenge = { cards: FactCard[]; challengeKey: string };

export function MathFactsApp() {
  if (!hasSupabaseConfig()) return <LocalMode />;
  return <ProfileGate>{session => <PracticeApp
    key={`${session.profile.id}:${session.student?.id ?? "owner"}`}
    cloudUser={{id:session.profile.id,email:session.profile.email} as User}
    account={session.profile} student={session.student}
    initialView={session.mode === "owner" ? "students" : "practice"}
  />}</ProfileGate>;
}

function LocalMode() {
  const [users, setUsers] = useState<LocalUser[]>([DEFAULT_LOCAL_USER]);
  const [deletedUsers, setDeletedUsers] = useState<DeletedLocalUser[]>([]);
  const [choosing, setChoosing] = useState(true);
  const [activeUserId, setActiveUserId] = useState(DEFAULT_LOCAL_USER.id);

  useEffect(() => {
    try {
      const archived = JSON.parse(localStorage.getItem(LOCAL_DELETED_USERS_KEY) ?? "[]") as DeletedLocalUser[];
      const retained = archived.filter(user => Date.parse(user.deletedAt) + 30 * 86400000 > Date.now());
      for (const user of archived) if (!retained.includes(user)) {
        localStorage.removeItem(progressStorageKey(user.id));
        localStorage.removeItem(voiceMappingsStorageKey(user.id));
        if (user.id === DEFAULT_LOCAL_USER.id) {
          localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(`${VOICE_MAPPINGS_KEY}:local`);
        }
      }
      localStorage.setItem(LOCAL_DELETED_USERS_KEY, JSON.stringify(retained));
      setDeletedUsers(retained);
    } catch { /* Keep saved practice intact if browser storage is unavailable. */ }
    const savedUsers = readLocalUsers();
    const savedActiveUserId = localStorage.getItem(LOCAL_ACTIVE_USER_KEY);
    setUsers(savedUsers);
    setActiveUserId(savedUsers.some((user) => user.id === savedActiveUserId) ? savedActiveUserId! : savedUsers[0].id);
  }, []);

  const persistUsers = (nextUsers: LocalUser[]) => {
    setUsers(nextUsers);
    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(nextUsers));
  };

  const addUser = (name: string) => {
    const newUser = { id: crypto.randomUUID(), name: name.trim(), createdAt: new Date().toISOString() };
    persistUsers([...users, newUser]);
  };

  const deleteUser = (userId: string) => {
    if (users.length <= 1) return;
    const deleted = users.find(user => user.id === userId);
    if (!deleted) return;
    const archived = [...deletedUsers, { ...deleted, deletedAt: new Date().toISOString() }];
    localStorage.setItem(LOCAL_DELETED_USERS_KEY, JSON.stringify(archived));
    setDeletedUsers(archived);
    const nextUsers = users.filter((user) => user.id !== userId);
    persistUsers(nextUsers);
    if (activeUserId === userId) {
      setActiveUserId(nextUsers[0].id);
      localStorage.setItem(LOCAL_ACTIVE_USER_KEY, nextUsers[0].id);
    }
  };

  const restoreUser = (userId: string) => {
    const user = deletedUsers.find(user => user.id === userId);
    if (!user || Date.parse(user.deletedAt) + 30 * 86400000 <= Date.now()) throw new Error("The 30-day recovery period has ended. Reload to update the list.");
    persistUsers([...users, { id: user.id, name: user.name, createdAt: user.createdAt }]);
    const archived = deletedUsers.filter(user => user.id !== userId);
    localStorage.setItem(LOCAL_DELETED_USERS_KEY, JSON.stringify(archived));
    setDeletedUsers(archived);
  };

  const selectUser = (userId: string) => {
    setActiveUserId(userId); setChoosing(false);
    localStorage.setItem(LOCAL_ACTIVE_USER_KEY, userId);
  };

  const activeUser = users.find((user) => user.id === activeUserId) ?? users[0];
  if (choosing) return <main className="identity-page"><div className="identity-panel"><BrandLogo className="identity-brand"/><h1>Who’s practicing?</h1><p className="muted">Choose your name. A little practice goes a long way.</p><div className="student-picker">{users.map(user => <button className="identity-card" key={user.id} onClick={() => selectUser(user.id)}><StudentAvatar studentId={user.id} name={user.name}/><strong>{user.name}</strong><small>Let’s practice →</small></button>)}</div><p className="fine-print">Local profiles · saved on this computer</p></div></main>;
  return <ProfileContext.Provider value={{student:false,switchPerson:()=>setChoosing(true)}}><PracticeApp
    key={activeUser.id}
    cloudUser={null}
    isAdmin
    localUsers={users}
    deletedLocalUsers={deletedUsers}
    onRestoreLocalUser={restoreUser}
    localUserId={activeUser.id}
    localUserName={activeUser.name}
    onAddLocalUser={addUser}
    onDeleteLocalUser={deleteUser}
    onSelectLocalUser={selectUser}
  /></ProfileContext.Provider>;
}

type PracticeAppProps = {
  student?: AccessStudent;
  initialView?: View;
  cloudUser: User | null;
  account?: AccountProfile | null;
  isAdmin?: boolean;
  localUsers?: LocalUser[];
  deletedLocalUsers?: DeletedLocalUser[];
  onRestoreLocalUser?: (userId: string) => void;
  localUserId?: string;
  localUserName?: string;
  onAddLocalUser?: (name: string) => void;
  onDeleteLocalUser?: (userId: string) => void;
  onSelectLocalUser?: (userId: string) => void;
};

function PracticeApp({ student, initialView = "practice", cloudUser, account = null, isAdmin: localAdmin = false, localUsers = [], deletedLocalUsers = [], onRestoreLocalUser, localUserId, localUserName, onAddLocalUser, onDeleteLocalUser, onSelectLocalUser }: PracticeAppProps) {
  const isAdmin = !student && (account?.role === "admin" || localAdmin);
  const [cloudStudents, setCloudStudents] = useState<StudentProfile[]>(student ? [student] : []);
  const [studentsLoading, setStudentsLoading] = useState(Boolean(cloudUser) && !student);
  const [selectedStudentId, setSelectedStudentId] = useState(student?.id ?? "");
  const activeStudent = cloudStudents.find((student) => student.id === selectedStudentId) ?? null;
  const progressOwnerId = cloudUser ? selectedStudentId : (localUserId ?? DEFAULT_LOCAL_USER.id);
  const connected = Boolean(cloudUser);
  const [view, setView] = useState<View>(initialView);
  const practiceVisible = view === "practice" || view === "history" || view === "progress";
  const loadFor = !connected || student || practiceVisible ? progressOwnerId : "";
  const [historyLocalUserId, setHistoryLocalUserId] = useState(localUserId ?? "local-default");
  const [preferences, setPreferences] = useState(defaultPreferences);
  const [comfortOpen, setComfortOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [waitingForNext, setWaitingForNext] = useState(false);
  const retryRef = useRef(false);
  const beforeAnswerRef = useRef<AutomaticProgress | null>(null);
  const pausedFeedbackRef = useRef(false);
  const microphonePassedRef = useRef(false);
  useEffect(() => { setPreferences(readPreferences()); microphonePassedRef.current = microphoneConfirmed(); }, []);
  const [phase, setPhase] = useState<Phase>("setup");
  // Changing screens after scrolling through a long report or grid must
  // bring the next screen's heading and primary actions back into view.
  useEffect(() => { window.scrollTo(0, 0); }, [view, phase]);
  const [celebrating, setCelebrating] = useState<CelebrationChoice | null>(null);
  const dismissCelebration = useCallback(() => setCelebrating(null), []);
  const [operation, setOperation] = useState<Operation>("add");
  const [questionCount, setQuestionCount] = useState(50);
  const [worstFactCounts, setWorstFactCounts] = useState<Record<Operation, number | null>>({ add: null, sub: null, mul: null });
  const [selectedFacts, setSelectedFacts] = useState<Record<Operation, Set<string>>>(() => ({
    add: new Set(makeCards("add").map((card) => card.id)),
    sub: new Set(makeCards("sub").map((card) => card.id)),
    mul: new Set(makeCards("mul").map((card) => card.id)),
  }));
  const [loadedProgress, setAutomaticity] = useState<AutomaticProgress | null>(null);
  const automaticity = loadedProgress?.learnerId === progressOwnerId ? loadedProgress : null;
  const syncRef = useRef<PracticeSync | null>(null);
  const automaticityRef = useRef<AutomaticProgress | null>(null);
  const [loaded, setProgressReady] = useState(false);
  const [retryProgress, setRetryProgress] = useState(0);
  const progressReady = loaded && Boolean(automaticity);
  const [historyOwner, setHistoryOwner] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [retryHistory, setRetryHistory] = useState(0);
  const historyLoaded = !connected || historyOwner === progressOwnerId;
  const [completedRound, setCompletedRound] = useState<SavedSession | null>(null);
  const [completedSnapshot, setCompletedSnapshot] = useState<AutomaticProgress | null>(null);
  const [syncMessage, setSyncMessage] = useState("");
  const [sessionNotice, setSessionNotice] = useState("");
  const selectionRef = useRef<Extract<Selection, { kind: "question" }> | null>(null);
  const recordPresentationRef = useRef<() => void>(() => undefined);
  const recordInvalidRef = useRef<(reason: string) => void>(() => undefined);
  const [pendingChallenge, setPendingChallenge] = useState<Challenge>();
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const worstFactCount = worstFactCounts[operation];
  const refreshFive = phase === "results" && !!completedSnapshot?.session?.toughestFive && worstFactCount === 5;
  const rankedFacts = useMemo(() => worstFactCount !== null && historyLoaded && view === "practice" && (phase === "setup" || phase === "mic-check" || refreshFive)
    ? rankWorstFacts(operation, sessions, automaticity, worstFactCount) : [], [worstFactCount, view, phase, operation, sessions, automaticity, historyLoaded, refreshFive]);
  const practiceFactIds = worstFactCount === null ? selectedFacts[operation]
    : new Set(rankedFacts.slice(0, worstFactCount).map(item => item.card.id));
  const [current, setCurrent] = useState<FactCard | null>(null);
  const [progress, setProgress] = useState(0);
  const [heard, setHeard] = useState("");
  const [speechReport, setSpeechReport] = useState("");
  const [listenState, setListenState] = useState("");
  const [result, setResult] = useState<AnswerFeedback | null>(null);
  const [pendingWrong, setPendingWrong] = useState<PendingWrong | null>(null);
  const [speechSupported, setSpeechSupported] = useState(true);
  const [localSpeechStatus, setLocalSpeechStatus] = useState<LocalSpeechStatus | "browser">("browser");
  const [localSpeechError, setLocalSpeechError] = useState("");
  const [numberSpeechStatus, setNumberSpeechStatus] = useState<"idle" | "loading" | "ready" | "failed">("loading");
  const [numberSpeechActive, setNumberSpeechActive] = useState(false);
  const [numberSpeechError, setNumberSpeechError] = useState("");
  const numberSpeechActiveRef = useRef(false);
  const localSpeechReadyRef = useRef(false);
  const numberPreparationVersion = useRef(0);
  const enableNumberSpeech = useCallback(async (remember = true) => {
    const version = ++numberPreparationVersion.current;
    setNumberSpeechStatus("loading");
    setNumberSpeechError("");
    try {
      await prepareNumberSpeech();
      if (version !== numberPreparationVersion.current) return;
      if (remember) saveVoiceMode("numbers");
      numberSpeechActiveRef.current = true;
      localSpeechReadyRef.current = false;
      setNumberSpeechActive(true);
      setSpeechSupported(true);
      setNumberSpeechStatus("ready");
      setLocalSpeechStatus("browser");
    } catch (error) {
      if (version !== numberPreparationVersion.current) return;
      numberSpeechActiveRef.current = false;
      setNumberSpeechActive(false);
      setNumberSpeechStatus("failed");
      setNumberSpeechError(error instanceof Error ? error.message : "Could not prepare number recognition.");
      setSpeechSupported(Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition));
    }
  }, []);
  const selectBrowserSpeech = useCallback((remember = true) => {
    numberPreparationVersion.current++;
    numberSpeechActiveRef.current = false;
    localSpeechReadyRef.current = false;
    setNumberSpeechActive(false);
    setNumberSpeechStatus("idle");
    setNumberSpeechError("");
    setLocalSpeechStatus("browser");
    setSpeechSupported(Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition));
    if (remember) saveVoiceMode("browser");
  }, []);
  const prepareSpeech = useCallback(async (remember = true) => {
    const version = ++numberPreparationVersion.current;
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    const ready = await prepareLocalSpeech(Recognition,
      status => { if (version === numberPreparationVersion.current) setLocalSpeechStatus(status); },
      message => { if (version === numberPreparationVersion.current) setLocalSpeechError(message); },
      remember);
    if (version !== numberPreparationVersion.current) return;
    if (!ready && !remember) { await enableNumberSpeech(false); return; }
    localSpeechReadyRef.current = ready;
    if (ready) {
      if (remember) saveVoiceMode("local");
      numberSpeechActiveRef.current = false;
      setNumberSpeechActive(false);
      setNumberSpeechStatus("idle");
      setNumberSpeechError("");
      setSpeechSupported(true);
    }
  }, [enableNumberSpeech]);
  const needsSpeech = view === "practice" || view === "microphone";
  useEffect(() => {
    if (!needsSpeech) return;
    const mode = readVoiceMode();
    if (mode === "browser" && (window.SpeechRecognition ?? window.webkitSpeechRecognition)) selectBrowserSpeech(false);
    else if (mode === "local") void prepareSpeech(false);
    else void enableNumberSpeech(false);
    const preparation = numberPreparationVersion;
    return () => { preparation.current++; };
  }, [needsSpeech, enableNumberSpeech, prepareSpeech, selectBrowserSpeech]);
  const [recognitionFailed, setRecognitionFailed] = useState(false);
  const [questionReady, setQuestionReady] = useState(false);

  const loadStudents = useCallback(async () => {
    if (student) { setCloudStudents([student]); setSelectedStudentId(student.id); setStudentsLoading(false); return; }
    if (!cloudUser) return;
    setStudentsLoading(true);
    try {
      const payload = await accountRequest("/api/students");
      const loaded = payload.students as StudentProfile[];
      setCloudStudents(loaded);
      setSelectedStudentId((current) => {
        const stored = localStorage.getItem(`${ACTIVE_STUDENT_KEY}:${cloudUser.id}`);
        const next = loaded.some((student) => student.id === current)
          ? current
          : loaded.some((student) => student.id === stored) ? stored! : (loaded[0]?.id ?? "");
        if (next) localStorage.setItem(`${ACTIVE_STUDENT_KEY}:${cloudUser.id}`, next);
        return next;
      });
    } finally {
      setStudentsLoading(false);
    }
  }, [cloudUser, student]);

  useEffect(() => { void loadStudents(); }, [loadStudents]);

  const selectStudent = (studentId: string) => {
    if (studentId !== selectedStudentId) {
      setProgressReady(false);
      automaticityRef.current = null;
      setAutomaticity(null);
      setSessions([]);
      setHistoryOwner("");
      setCompletedRound(null);
    }
    setWorstFactCounts({ add: null, sub: null, mul: null });
    setSelectedStudentId(studentId);
    if (cloudUser) localStorage.setItem(`${ACTIVE_STUDENT_KEY}:${cloudUser.id}`, studentId);
    setPhase("setup");
  };

  const statesRef = useRef<Record<string, CardState>>({});
  const voiceMappingsRef = useRef<Record<string, number>>({});
  const questionStartRef = useRef(0);
  const soundResponseMsRef = useRef<number | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const startListeningRef = useRef<(card: FactCard) => void>(() => undefined);
  const answerHandledRef = useRef(false);
  const timeoutRef = useRef<number | null>(null);
  const nextRef = useRef<number | null>(null);

  const stopListening = useCallback(() => {
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    if (recognitionRef.current) {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      recognition.onend = null;
      recognition.onresult = null;
      recognition.onnomatch = null;
      recognition.onerror = null;
      recognition.onstart = null;
      recognition.onaudiostart = null;
      recognition.onsoundstart = null;
      recognition.onspeechstart = null;
      recognition.onspeechend = null;
      recognition.abort();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setProgressReady(false);
    setSyncMessage("");
    setHistoryOwner("");
    setHistoryError("");
    setCompletedRound(null);
    setCompletedSnapshot(null);
    setPendingChallenge(undefined);
    automaticityRef.current = null;
    beforeAnswerRef.current = null;
    selectionRef.current = null;
    setAutomaticity(null);
    setSessions([]);
    if (!loadFor) return;
    const id = loadFor;
    const saved = readProgress(id);
    const restore = (data: Persisted) => {
      if (cancelled) return;
      const auto = data.automaticity?.learnerId === id
        ? compactProgress(data.automaticity)
        : createAutomaticProgress(id, [...makeCards("add"), ...makeCards("sub"), ...makeCards("mul")], data.states, Intl.DateTimeFormat().resolvedOptions().timeZone);
      automaticityRef.current = auto; setAutomaticity(auto);
      statesRef.current = data.states; setSessions(data.sessions);
      const savedRound = auto.session?.challengeKey && auto.session.status === "ended" ? null : auto.session;
      const lastRound = savedRound?.toughestFive ? null : savedRound;
      setOperation(auto.session?.operation ?? "add");
      setQuestionCount(savedRound?.targetCount ?? 50);
      setWorstFactCounts({ add: null, sub: null, mul: null, ...(savedRound?.toughestFive && { [savedRound.operation]: 5 }) });
      setSelectedFacts({
        add: new Set(lastRound?.operation === "add" ? lastRound.factIds : makeCards("add").map(c => c.id)),
        sub: new Set(lastRound?.operation === "sub" ? lastRound.factIds : makeCards("sub").map(c => c.id)),
        mul: new Set(lastRound?.operation === "mul" ? lastRound.factIds : makeCards("mul").map(c => c.id)),
      });
      setProgressReady(true);
    };
    voiceMappingsRef.current = readVoiceMappings(id);
    const savedMappings = voiceMappingsRef.current;
    const client = supabaseBrowser();
    const sync = connected ? new PracticeSync(id, (message, snapshot) => {
      if (cancelled) return;
      setSyncMessage(message);
      if (snapshot && snapshot.learnerId === id && automaticityRef.current?.session?.status === "ended") {
        automaticityRef.current = snapshot;
        setAutomaticity(snapshot);
      }
    }) : null;
    syncRef.current = sync;
    if (sync) {
      void queueProgressWrite(id, () => sync.open(saved)).then(value => {
        if (cancelled) return;
        restore({ ...value, sessions: value.pending });
        sync.sync();
      }).catch(error => { if (!cancelled) setSyncMessage(error instanceof Error ? error.message : "Progress could not be loaded."); });
      if (client && navigator.onLine) void loadVoiceMappings(client, id).then(cloudMappings => {
        if (cancelled) return;
        const merged = { ...cloudMappings, ...savedMappings };
        voiceMappingsRef.current = merged;
        localStorage.setItem(voiceMappingsStorageKey(id), JSON.stringify(merged));
      }).catch(() => undefined);
    } else restore(saved);
    const reconnect = () => {
      sync?.sync();
      setHistoryError("");
      setRetryHistory(n => n + 1);
    };
    const flush = () => sync?.sync();
    window.addEventListener("online", reconnect);
    window.addEventListener("pagehide", flush);
    const interval = sync ? window.setInterval(flush, 30000) : null;
    if ("serviceWorker" in navigator) {
      if (process.env.NODE_ENV === "production") {
        navigator.serviceWorker.register("/sw.js").catch(() => undefined);
      } else {
        // An old offline shell can refer to styles removed by a later dev build.
        navigator.serviceWorker.getRegistrations().then(async (registrations) => {
          for (const registration of registrations) {
            const worker = registration.active ?? registration.waiting ?? registration.installing;
            if (worker && new URL(worker.scriptURL).pathname === "/sw.js") {
              await registration.unregister();
            }
          }
          const keys = await caches.keys();
          await Promise.all(keys.filter((key) => key.startsWith("math-facts-")).map((key) => caches.delete(key)));
        }).catch(() => undefined);
      }
    }
    return () => {
      cancelled = true;
      sync?.sync();
      syncRef.current = null;
      window.removeEventListener("online", reconnect);
      window.removeEventListener("pagehide", flush);
      if (interval !== null) window.clearInterval(interval);
      stopListening(); releaseSafariNumberAudio();
      if (nextRef.current !== null) window.clearTimeout(nextRef.current);
    };
  }, [connected, loadFor, stopListening, retryProgress]);

  const needsHistory = view === "history" || view === "progress" || worstFactCount !== null;
  useEffect(() => {
    if (!connected || !progressReady || !needsHistory || !loadFor || historyLoaded) return;
    const controller = new AbortController();
    const sync = syncRef.current;
    const pending = sync?.pending ?? [];
    setHistoryError("");
    void loadPracticeHistory(loadFor, controller.signal).then(records => {
      if (controller.signal.aborted || sync !== syncRef.current) return;
      setSessions(current => distinctSessions([...current, ...pending, ...(sync?.pending ?? [])], records));
      setHistoryOwner(loadFor);
    }).catch(error => {
      if (!controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : "Could not load practice history.");
    });
    return () => controller.abort();
  }, [connected, progressReady, loadFor, needsHistory, historyLoaded, retryHistory]);

  const saveProgress = useCallback((nextStates: Record<string, CardState>, nextSessions: SavedSession[], completed?: SavedSession) => {
    const auto = automaticityRef.current;
    if (!progressOwnerId || auto?.learnerId !== progressOwnerId) return;
    statesRef.current = nextStates;
    if (completed) { setSessions(nextSessions); setCompletedRound(completed); setCompletedSnapshot(auto); }
    if (connected) {
      const sync = syncRef.current;
      if (sync?.id !== progressOwnerId) return;
      if (completed) setSyncMessage("Saving your round…");
      sync.save(auto, nextStates, completed);
    } else {
      try {
        localStorage.setItem(progressStorageKey(progressOwnerId), JSON.stringify({ states: nextStates, sessions: nextSessions, automaticity: auto }));
        setSyncMessage("");
      } catch { setSyncMessage("Device storage is full. This round is only available on this page."); }
    }
  }, [connected, progressOwnerId]);

  const persistAutomaticity = useCallback((next: AutomaticProgress) => {
    if (next.learnerId !== progressOwnerId) return;
    const compact = compactProgress(next);
    automaticityRef.current = compact;
    setAutomaticity(compact);
    saveProgress(statesRef.current, sessions);
  }, [saveProgress, sessions, progressOwnerId]);

  const sessionRecord = (auto: AutomaticProgress): SavedSession | null => {
    const session = auto.session;
    if (!session) return null;
    return { id: session.id, operation: session.operation, startedAt: new Date(session.startedAt).toISOString(), endedAt: new Date(session.endedAt ?? Date.now()).toISOString(), attempts: auto.events.filter(e => e.sessionId === session.id && (e.unrecognized || e.disputed || (e.result !== "INVALID" && e.result !== "ABANDONED"))).map(e => {
      const parts = e.factId.split("-"); const op = parts[0] as Operation;
      return { id: e.id, fact: `${parts[1]} ${operationSymbol(op)} ${parts[2]}`, operation: op, correct: e.correct, answerCorrect: e.correct, responseMs: e.responseMs, heard: e.heard, at: new Date(e.completedAt).toISOString(), audit: e };
    }) };
  };

  const finishSession = useCallback((notice = "") => {
    stopListening();
    releaseSafariNumberAudio();
    const auto = automaticityRef.current;
    if (!auto?.session || auto.learnerId !== progressOwnerId || auto.session.status === "ended") return;
    if (nextRef.current !== null) window.clearTimeout(nextRef.current);
    setPaused(false);
    const next = compactProgress(endAutomaticSession(auto));
    automaticityRef.current = next; setAutomaticity(next);
    const completed = sessionRecord(next)!;
    const { scored } = practiceMetrics(completed.attempts);
    setCelebrating(auto.session.gradedCount >= auto.session.targetCount && shouldCelebrate(scored, scored.length) ? chooseCelebration() : null);
    saveProgress(statesRef.current, [completed, ...sessions.filter(s => s.id !== completed.id)], completed);
    setOperation(completed.operation);
    setSessionNotice(notice); setPhase("results"); setCurrent(null); selectionRef.current = null;
  }, [saveProgress, sessions, stopListening, progressOwnerId]);

  const advance = useCallback(() => {
    const auto = automaticityRef.current;
    if (!auto?.session) return;
    const prepared = endAnswerExposure(auto);
    automaticityRef.current = prepared;
    const enabled = makeCards(prepared.session!.operation).filter(card => prepared.session!.factIds.includes(card.id));
    const choice = selectNextQuestion(prepared, enabled);
    if (choice.kind === "none") {
      finishSession(prepared.session!.gradedCount >= prepared.session!.targetCount ? "" : choice.reason + (choice.nextUsefulAt ? ` Next useful review: ${new Date(choice.nextUsefulAt).toLocaleString()}.` : ""));
      return;
    }
    selectionRef.current = choice; retryRef.current = false;
    setWaitingForNext(false);
    setListenState("Opening microphone…");
    setCurrent(choice.fact); setPendingWrong(null); setQuestionReady(false); setHeard(""); setResult(null);
    setProgress(prepared.session!.gradedCount);
    nextRef.current = window.setTimeout(() => startListeningRef.current(choice.fact), 100);
  }, [finishSession]);

  useEffect(() => {
    recordPresentationRef.current = () => {
      const auto = automaticityRef.current, selection = selectionRef.current;
      if (!auto || !selection || auto.session?.current) return;
      persistAutomaticity(presentQuestion(auto, selection));
    };
    recordInvalidRef.current = (reason) => {
      const auto = automaticityRef.current, presentation = auto?.session?.current;
      if (!auto || !presentation) return;
      persistAutomaticity(applyAttemptResult(auto, { presentationId: presentation.id, correct: false, responseMs: 0, invalid: true, heard: reason }));
      // A technical retry is a new exposure, never a second cold check.
      retryRef.current = true;
      if (selectionRef.current?.attemptKind === "check") selectionRef.current = { ...selectionRef.current, attemptKind: "extra" };
    };
  }, [persistAutomaticity]);

  const handleResponse = useCallback((card: FactCard, transcript: string, parsed: number | null, responseMs: number, timingReliable = true, recognitionDecision?: "unrecognized" | "confirmed-wrong") => {
    const auto = automaticityRef.current, presentation = auto?.session?.current;
    if (answerHandledRef.current || !auto || !presentation || presentation.fact.id !== card.id) return;
    answerHandledRef.current = true;
    stopListening();
    const answerCorrect = parsed === answerFor(card);
    const unrecognized = recognitionDecision === "unrecognized";
    const confirmedWrong = recognitionDecision === "confirmed-wrong";
    const comparable = timingReliable && !retryRef.current;
    const passed = answerCorrect && comparable && responseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs;
    beforeAnswerRef.current = auto;
    let next = applyAttemptResult(auto, { presentationId: presentation.id, correct: answerCorrect, firstAnswerCorrect: answerCorrect, responseMs, timeout: parsed === null && !recognitionDecision, heard: transcript, timingReliable, retry: retryRef.current, unrecognized, confirmedWrong });
    if (next === auto) return;
    if (unrecognized) {
      setHeard(transcript);
      setResult({ text: timingReliable ? `I heard something different · ${responseSeconds(responseMs)} seconds` : "I heard something different", tone: "neutral" });
      setListenState("Choose how to count this answer");
      setWaitingForNext(false);
      persistAutomaticity(next);
      return;
    }
    const audit = next.events.at(-1)!;
    // Legacy metrics remain available for historical views. They no longer select
    // questions or award mastery; both fast speeds receive the same grade.
    const previousState = statesRef.current[card.id];
    const nextState = updateCardState(previousState ?? defaultState(card.id), !answerCorrect ? "again" : passed ? "good" : "hard", responseMs);
    if (comparable) { statesRef.current = { ...statesRef.current, [card.id]: nextState }; }
    setHeard(transcript || "No answer heard"); setListenState("");
    const elapsed = !timingReliable && (confirmedWrong || responseMs < 50) ? " · Timing unavailable" : ` · ${responseSeconds(responseMs)} seconds${timingReliable ? "" : " (estimated)"}`;
    setResult(!answerCorrect
      ? { text: `Keep practicing${elapsed}`, tone: "wrong", correctAnswer: answerFor(card) }
      : comparable ? timedCorrectFeedback(responseMs) : { text: `Correct!${elapsed}`, tone: "good" });
    if (!comparable) setListenState(retryRef.current ? "Retry practice · no speed or mastery result" : "Answer recorded · timing unavailable");
    if (answerCorrect && preferences.successSound) {
      try { const context = new AudioContext(), tone = context.createOscillator(), gain = context.createGain(); tone.frequency.value = 660; gain.gain.setValueAtTime(.035, context.currentTime); gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .17); tone.connect(gain).connect(context.destination); tone.start(); tone.stop(context.currentTime + .18); tone.onended = () => void context.close(); } catch { /* Feedback never blocks practice. */ }
    }
    setProgress(next.session!.gradedCount);
    if (!answerCorrect) {
      next = beginAnswerExposure(next, card);
      if (!confirmedWrong) setPendingWrong({ card, transcript, attemptId: audit.id, previousState });
    }
    setWaitingForNext(!answerCorrect);
    if (answerCorrect) nextRef.current = window.setTimeout(advance, passed ? 1200 : 1800);
    persistAutomaticity(next);
  }, [advance, persistAutomaticity, stopListening, preferences]);

  const startListening = useAnswerRecognition({
    numberSpeechActiveRef, localSpeechReadyRef, answerHandledRef, retryRef,
    recognitionRef, timeoutRef, soundResponseMsRef, questionStartRef, voiceMappingsRef,
    recordInvalidRef, recordPresentationRef, setSpeechSupported, setQuestionReady,
    setRecognitionFailed, setListenState, setHeard, setSpeechReport, setLocalSpeechStatus,
    setResult, handleResponse, stopListening,
  });
  useEffect(() => { startListeningRef.current = startListening; }, [startListening]);

  const startPractice = (checked = false, challenge?: Challenge, useUpdatedSet = false) => {
    if (!speechSupported || numberSpeechStatus === "loading" || !progressReady || !automaticityRef.current) return;
    // Repeat preserves the completed round's exact facts. A new targeted round
    // recomputes the weakest facts using the student's latest saved results.
    const previous = automaticityRef.current;
    const repeat = phase === "results" && !useUpdatedSet ? previous.session : null;
    const fixed = previous.session?.status === "ended" ? repeat : previous.session;
    const chosenIds = fixed ? new Set(fixed.factIds) : practiceFactIds;
    const cards = challenge?.cards ?? makeCards(fixed?.operation ?? operation).filter(card => chosenIds.has(card.id));
    if (!cards.length) return;
    if (!checked && !microphonePassedRef.current && !microphoneConfirmed()) { setPendingChallenge(challenge); setPhase("mic-check"); return; }
    if (preferences.celebrationSound) prepareCelebrationAudio();
    if (numberSpeechActiveRef.current) prepareSafariNumberAudio();
    setCelebrating(null);
    const next = previous.session && previous.session.status !== "ended"
      ? resumeAutomaticSession(previous)
      : startAutomaticSession(previous, { id: crypto.randomUUID(), operation: repeat?.operation ?? operation, cards,
          toughestFive: !challenge && (repeat ? repeat.toughestFive : worstFactCount === 5),
          targetCount: challenge ? AUTOMATICITY_CONFIG.dailyChallengeQuestions : repeat?.targetCount ?? questionCount,
          challengeKey: challenge?.challengeKey ?? repeat?.challengeKey });
    const round = next.session!;
    setOperation(round.operation);
    if (!round.challengeKey && !challenge) {
      setQuestionCount(round.targetCount);
      if (!round.toughestFive) setSelectedFacts(current => ({ ...current, [round.operation]: new Set(round.factIds) }));
    }
    persistAutomaticity(next);
    setPaused(false); retryRef.current = false; setPhase("practice"); setView("practice"); setSessionNotice(""); setPendingWrong(null);
    advance();
  };

  const restartRecognition = () => {
    if (current && !answerHandledRef.current) {
      recordInvalidRef.current("Manual recognition restart; no answer scored.");
      if (numberSpeechActiveRef.current && needsPersistentNumberAudio()) {
        stopListening();
        prepareSafariNumberAudio();
      }
      startListening(current);
    }
  };

  const allowPendingAnswer = () => {
    const before = beforeAnswerRef.current;
    const progress = automaticityRef.current;
    const attempt = progress?.events.at(-1);
    if (!pendingWrong || !progress || !attempt || attempt.id !== pendingWrong.attemptId || before?.session?.current?.id !== attempt.id) return;
    beforeAnswerRef.current = null;
    // Keep the exposure to the answer the student already saw, then discard
    // the grade and any learning updates it caused.
    const reviewed = endAnswerExposure(progress);
    const next = applyAttemptResult({ ...before, revision: reviewed.revision, exposures: reviewed.exposures }, {
      presentationId: attempt.id, correct: false, responseMs: attempt.responseMs, heard: attempt.heard,
      timingReliable: attempt.timingReliable, retry: attempt.retry, disputed: true,
    });
    const states = { ...statesRef.current };
    if (pendingWrong.previousState) states[pendingWrong.card.id] = pendingWrong.previousState;
    else delete states[pendingWrong.card.id];
    statesRef.current = states;
    persistAutomaticity(next);
    advance();
  };
  const resolveUnrecognized = (markWrong: boolean) => {
    const before = beforeAnswerRef.current;
    const progress = automaticityRef.current;
    const attempt = progress?.events.at(-1);
    if (!current || !progress || !before?.session?.current || !attempt?.unrecognized || attempt.id !== before.session.current.id) return;
    beforeAnswerRef.current = null;
    if (!markWrong) {
      advance();
      return;
    }
    // Apply the explicit grade from the original presentation so it replaces
    // the unscored record and consumes exactly one question.
    automaticityRef.current = { ...before, revision: progress.revision };
    answerHandledRef.current = false;
    handleResponse(current, attempt.heard, null, attempt.responseMs, attempt.timingReliable !== false, "confirmed-wrong");
  };
  const pausePractice = () => {
    if (nextRef.current !== null) window.clearTimeout(nextRef.current);
    pausedFeedbackRef.current = answerHandledRef.current;
    if (!answerHandledRef.current) { recordInvalidRef.current("Round paused; no answer scored."); retryRef.current = true; }
    stopListening(); releaseSafariNumberAudio();
    if (automaticityRef.current) persistAutomaticity(pauseAutomaticSession(automaticityRef.current));
    setPaused(true);
  };
  const resumePractice = () => {
    if (numberSpeechActiveRef.current) prepareSafariNumberAudio();
    if (automaticityRef.current) persistAutomaticity(resumeAutomaticSession(automaticityRef.current));
    setPaused(false);
    if (pausedFeedbackRef.current) { if (!waitingForNext && result?.tone !== "neutral") advance(); }
    else if (current) startListening(current);
  };

  const exitPractice = () => {
    answerHandledRef.current = true;
    if (nextRef.current !== null) window.clearTimeout(nextRef.current);
    nextRef.current = null;
    finishSession("Session ended early. Only completed answers count.");
  };

  const allCards = useMemo(() => makeCards(operation), [operation]);
  const targetCount = automaticity?.session?.targetCount ?? questionCount;

  const subjectSummary = useMemo(() => view === "practice" && phase === "setup" && automaticity
    ? getProgressSummary(automaticity, allCards) : null, [view, phase, automaticity, allCards]);
  const currentSession = phase === "results" && progressReady ? completedRound : null;
  const accountName = student?.name || account?.displayName || account?.email || localUserName;

  const voiceMode = numberSpeechActive ? "numbers" : localSpeechStatus === "ready" ? "local" : "browser";
  const preparingVoice = numberSpeechStatus === "loading" || localSpeechStatus === "checking" || localSpeechStatus === "downloading";
  const microphoneSettings = (
        <section className="voice-settings" aria-labelledby="voice-settings-title">
          <div className="voice-settings-copy">
            <div className="voice-settings-heading"><h2 id="voice-settings-title">Voice recognition</h2><span className="voice-mode">{numberSpeechStatus === "loading" ? "Preparing number recognition…" : numberSpeechActive ? "Number recognition active" : localSpeechStatus === "ready" ? "On-device active" : speechSupported ? "Browser active" : "Recognition unavailable"}</span></div>
            <div role="status">
              <p>{numberSpeechActive ? "Using a local engine with a number-focused vocabulary. Your voice stays on this device." :
                numberSpeechStatus === "loading" ? "Preparing number recognition (about 40 MB on the first download)…" :
                localSpeechStatus === "browser" ? "Number recognition is the default. It runs on this device after a one-time download of about 40 MB. Browser recognition is available as a fallback." :
                localSpeechStatus === "ready" ? "The English speech pack is ready. Answers are recognized on this device." :
                localSpeechStatus === "checking" ? "Checking whether this browser supports on-device recognition…" :
                localSpeechStatus === "downloading" ? "Downloading the English speech pack. You can practice while it downloads." :
                localSpeechStatus === "unsupported" ? "This browser does not support the on-device English speech pack. Browser recognition is still available." :
                "The speech pack could not be prepared. You can still practice with browser recognition."}</p>
              {localSpeechStatus === "failed" && localSpeechError && <p className="voice-error">{localSpeechError}</p>}
              {numberSpeechError && <p className="voice-error">{numberSpeechError}</p>}
            </div>
          </div>
          <div className="voice-settings-action">
            {!numberSpeechActive && <button className="button primary" disabled={numberSpeechStatus === "loading"} onClick={() => void enableNumberSpeech()}>{numberSpeechStatus === "loading" ? "Preparing number recognition…" : numberSpeechStatus === "ready" ? "Use number recognition" : "Enable number recognition"}</button>}
            {(numberSpeechActive || (numberSpeechStatus === "failed" && localSpeechStatus !== "ready")) && typeof window !== "undefined" && (window.SpeechRecognition ?? window.webkitSpeechRecognition) && <button className="button secondary" onClick={() => selectBrowserSpeech()}>{numberSpeechActive ? "Use browser recognition" : "Keep using browser recognition"}</button>}
            {localSpeechStatus === "failed" && <button className="button primary" onClick={() => void prepareSpeech()}>Retry speech download</button>}
            {localSpeechStatus === "browser" && !numberSpeechActive && numberSpeechStatus !== "loading" && <button className="button secondary" onClick={() => void prepareSpeech()}>Try browser’s on-device pack</button>}
            {localSpeechStatus === "ready" && <button className="button secondary" onClick={() => selectBrowserSpeech()}>Use browser recognition</button>}
          </div>
          {!student && numberSpeechStatus !== "loading" && <SpeechTest key={numberSpeechActive ? "numbers" : localSpeechStatus === "ready" ? "local" : "browser"} local={localSpeechStatus === "ready"} numbers={numberSpeechActive} />}
        </section>
  );
  const frameProps = { avatarProgress: progressReady && automaticity?.learnerId === progressOwnerId ? automaticity : null, view, onNavigate: setView, onExit: () => setPhase("setup" as Phase), isAdmin, accountName, avatarStudentId: student?.id ?? (!cloudUser ? progressOwnerId : undefined), onPreferences: () => setComfortOpen(true) };
  const comfortDialog = comfortOpen && <PracticeDialog title="Make practice comfortable" onClose={() => setComfortOpen(false)}>
    <p>Correct answers move on automatically. After a wrong answer, choose Next question when you’re ready. Pause whenever you need a break.</p>
    {([["successSound", "Short success sound"], ["motion", "Animated gumdrop celebrations"], ["celebrationSound", "Celebration music"]] as const).map(([key, label]) => <label className="check-row" key={key}><input type="checkbox" checked={preferences[key]} onChange={event => {
      const next = { ...preferences, [key]: event.target.checked }; setPreferences(next); try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next)); } catch { /* Current visit still works. */ }
    }}/>{label}</label>)}
    <p className="muted">Response times always appear after each answer and in History. Celebrations last {CELEBRATION_MS / 1000} seconds, with {MUSIC_THEMES.length} tunes and {VISUAL_THEMES.length} scenes mixed independently.</p>
    <button className="button primary" onClick={() => setComfortOpen(false)}>Done</button>
  </PracticeDialog>;
  if (view === "microphone" && !student) return <AppFrame {...frameProps}>{comfortDialog}<MicrophoneCheck key={voiceMode} engine={voiceMode} preparing={preparingVoice} troubleshooting onBack={() => setView("students")}/><details className="microphone-advanced"><summary>Recognition settings and diagnostics</summary>{microphoneSettings}{speechReport && <details className="speech-test"><summary>Last practice recognition report</summary><textarea readOnly rows={8} value={speechReport} aria-label="Last recognition report"/></details>}</details></AppFrame>;
  if (phase === "mic-check" && view === "practice") return <AppFrame {...frameProps}>{comfortDialog}<MicrophoneCheck key={voiceMode} engine={voiceMode} preparing={preparingVoice} onBack={() => setPhase("setup")} onContinue={() => { microphonePassedRef.current = true; startPractice(true, pendingChallenge); }}/></AppFrame>;

  if (view === "users" && isAdmin && cloudUser) {
    return <AppFrame {...frameProps}>{comfortDialog}
      <UserManagement currentUserId={cloudUser.id} />
    </AppFrame>;
  }

  if (view === "students" && !student) {
    return <AppFrame {...frameProps}>{comfortDialog}
      {cloudUser
        ? <StudentManagement students={cloudStudents} activeStudentId={selectedStudentId} accountId={cloudUser.id} onSelectStudent={selectStudent} onChanged={loadStudents} />
        : <LocalUserManagement
            users={localUsers}
            activeUserId={progressOwnerId}
            onAddUser={onAddLocalUser ?? (() => undefined)}
            onDeleteUser={onDeleteLocalUser ?? (() => undefined)}
            deletedUsers={deletedLocalUsers}
            onRestoreUser={onRestoreLocalUser ?? (() => undefined)}
            onSelectUser={onSelectLocalUser ?? (() => undefined)}
          />}
      <div className="owner-microphone-help"><button className="text-button" onClick={() => setView("microphone")}>Microphone help</button><span>Sound check and recognition settings</span></div>
    </AppFrame>;
  }

  const loadStatus = <p className="notice" role="status">
    {syncMessage || (studentsLoading ? "Loading students…" : selectedStudentId || !cloudUser
      ? "Loading progress…" : "Add a student to see their history and progress.")}
    {syncMessage && !progressReady && <button className="button secondary" onClick={() => setRetryProgress(n => n + 1)}>Retry loading progress</button>}
  </p>;
  if (view === "history" || view === "progress") {
    const historyStudent = localUsers.find((student) => student.id === historyLocalUserId);
    const localHistory = cloudUser ? null : readProgress(historyLocalUserId);
    const historySessions = cloudUser ? sessions : localHistory!.sessions;
    const reportProgress = cloudUser ? automaticity : localHistory?.automaticity ?? null;
    const chooseFromReport = !cloudUser && historyLocalUserId !== progressOwnerId ? undefined : (facts: FactCard[]) => {
      const op = facts[0]?.operation;
      if (!op || (reportProgress?.session && reportProgress.session.status !== "ended")) return;
      setOperation(op);
      setWorstFactCounts(current => ({ ...current, [op]: null }));
      setSelectedFacts(current => ({ ...current, [op]: new Set(facts.map(card => card.id)) }));
      setQuestionCount(10);
      setPhase("setup");
      setView("practice");
    };
    const historyReady = !cloudUser || (progressReady && historyLoaded && automaticity?.learnerId === selectedStudentId);
    return <AppFrame {...frameProps}>{comfortDialog}
      <header className="topbar report-title"><h1>{view === "progress" ? "My progress" : "Practice history"}</h1></header>
      {!student && <div className="form-row">
        <label>Student
          {cloudUser
            ? <select value={selectedStudentId} onChange={(event) => selectStudent(event.target.value)} disabled={studentsLoading || cloudStudents.length === 0}>
                {cloudStudents.length === 0 && <option value="">No students yet</option>}
                {cloudStudents.map((student) => <option key={student.id} value={student.id}>{student.name}{isAdmin && student.ownerEmail ? ` — ${student.ownerEmail}` : ""}</option>)}
              </select>
            : <select value={historyLocalUserId} onChange={(event) => setHistoryLocalUserId(event.target.value)}>
                {localUsers.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}
              </select>}
        </label>
      </div>}
      {historyError ? <p className="notice" role="alert">{historyError} <button className="button secondary" onClick={() => setRetryHistory(n => n + 1)}>Retry history</button></p> : !progressReady && cloudUser ? loadStatus : !historyReady ? <p className="notice" role="status">Loading this student’s history and progress…</p> : <HistoryProgress initialOperation={view === "progress" ? operation : undefined} initialTab={view === "progress" ? "report" : "sessions"}
        onPractice={chooseFromReport && (card => chooseFromReport([card]))}
        onPracticeFacts={chooseFromReport}
        practicePaused={Boolean(reportProgress?.session && reportProgress.session.status !== "ended")}
        achievements={op => <Achievements operation={op} sessions={historySessions} progress={reportProgress}/>}
        key={`${view}:${cloudUser ? selectedStudentId : historyLocalUserId}`} name={cloudUser ? activeStudent?.name ?? "Student" : historyStudent?.name ?? "Learner"} sessions={historySessions} progress={reportProgress}>
      <SessionHistory sessions={historySessions} detailedDates onDelete={student ? undefined : async (sessionId) => {
        const ownerId = cloudUser ? selectedStudentId : historyLocalUserId;
        if (cloudUser) {
          if (!navigator.onLine) throw new Error("Connect to the internet to delete a saved session.");
          const sync = syncRef.current;
          if (!sync || sync.id !== ownerId) throw new Error("Select the student again.");
          await queueProgressWrite(ownerId, async () => {
            await accountRequest(`/api/sessions/${sessionId}`, { method: "DELETE" });
            rememberUploadedSessions(ownerId, [sessionId]);
            await sync.removeSession(sessionId);
            await forgetHistorySession(ownerId, sessionId);
          });
          if (sync !== syncRef.current) return;
        } else {
          const saved = readProgress(ownerId);
          saved.sessions = saved.sessions.filter(session => session.id !== sessionId);
          localStorage.setItem(progressStorageKey(ownerId), JSON.stringify(saved));
        }
        setSessions(current => current.filter(session => session.id !== sessionId));
      }} />
      </HistoryProgress>}
    </AppFrame>;
  }

  if (phase === "practice" && current) {
    return <main className="practice redesign-practice">
      <header className="practice-toolbar">
        <div className="round-identity"><StudentAvatar studentId={progressOwnerId} name={activeStudent?.name ?? localUserName ?? "Student"}/><div><strong>{activeStudent?.name ?? localUserName ?? "Student"}</strong><small>{operationLabel(operation)}</small></div></div>
        <div className="progress">{progress} of {targetCount} answered</div>
        <div className="round-actions"><button className="button secondary" onClick={pausePractice}>Ⅱ Pause</button><button className="button danger end-round" onClick={exitPractice}>End round early</button></div>
      </header>
      <div className="round-track" role="progressbar" aria-label="Questions answered" aria-valuemin={0} aria-valuemax={targetCount} aria-valuenow={progress}><span style={{ width: `${Math.min(100, progress / targetCount * 100)}%` }}/></div>
      <section className="practice-focus" aria-label="Current question">
        <p className="eyebrow">{questionReady ? "Say just the answer" : "Wait for the microphone"}</p>
        <div className={`fact ${questionReady ? "" : "fact-preparing"}`}>{questionReady ? <>{current.a} {operationSymbol(current.operation)} {current.b}</> : "Get ready…"}</div>
        <div className="practice-feedback" aria-live="polite" aria-atomic="true">
          <div className={`result ${result?.tone ?? ""}`}>{result?.text ?? (questionReady ? "Say your answer aloud" : "Opening the microphone…")}</div>
          {result?.correctAnswer !== undefined && <div className="answer-reveal">{current.a} {operationSymbol(operation)} {current.b} = {result.correctAnswer}</div>}
          {pendingWrong && <><p>Heard: <strong>{pendingWrong.transcript || "No answer"}</strong></p><button className="text-button" onClick={allowPendingAnswer}>That’s not what I said</button></>}
          {result?.tone === "neutral" && <div className="answer-actions"><button className="button secondary" onClick={() => resolveUnrecognized(true)}>Mark wrong</button>{" "}<button className="button primary" onClick={() => resolveUnrecognized(false)}>Move on</button></div>}
          {waitingForNext && <div className="answer-actions"><button className="button primary" onClick={advance}>{progress >= targetCount ? "See results" : "Next question"}</button></div>}
          {!result && recognitionFailed && <div className="recovery-actions"><p className="muted">{listenState}</p><button className="button primary" onClick={restartRecognition}>Try microphone again</button><p className="fine-print">No answer was scored. An adult can troubleshoot in Family controls.</p></div>}
        </div>
      </section>
      <footer className="practice-controls"><div className="speech-controls"><span className={`mic ${listenState.startsWith("Listening") ? "listening" : ""}`} aria-hidden="true">◉</span><div className="speech-status"><div className="listen-state">{result ? listenState || "Answer recorded" : listenState}</div><small>Voice practice · correct answers advance automatically</small></div></div><div className="heard">{heard ? `Heard: ${heard}` : "Say your answer when Listening appears."}</div></footer>
      {paused && <PracticeDialog title="Your round is paused." onClose={resumePractice}><p>{progress} answers recorded. Nothing is timed while you take a break.</p><p className="muted">An unanswered question becomes retry practice, with no speed or mastery credit.</p><div className="form-row"><button className="button primary" onClick={resumePractice}>Resume practice</button><button className="button danger" onClick={exitPractice}>End &amp; save round</button></div></PracticeDialog>}
    </main>;
  }

  if (cloudUser && studentsLoading) {
    return <AppFrame {...frameProps}>{comfortDialog}<div className="setup"><p className="muted">Loading students…</p></div></AppFrame>;
  }

  if (cloudUser && !activeStudent) {
    return <AppFrame {...frameProps}>{comfortDialog}<div className="setup"><h1>Add a student</h1><p className="muted">Create at least one student profile before starting practice.</p><button className="button primary" onClick={() => setView("students")}>Manage students</button></div></AppFrame>;
  }

  return <AppFrame {...frameProps}>{comfortDialog}
    {phase === "results" && currentSession ? (
      <RoundResults session={currentSession} progress={completedSnapshot} studentId={progressOwnerId}
        studentName={activeStudent?.name ?? localUserName ?? "Student"} preferences={preferences}
        celebrating={celebrating} dismissCelebration={dismissCelebration} notice={sessionNotice}
        syncMessage={syncMessage} connected={connected} retrySync={() => syncRef.current?.sync()}
        canRepeat={speechSupported && numberSpeechStatus !== "loading" && progressReady}
        nextFive={refreshFive && practiceFactIds.size > 0 ? () => startPractice(false, undefined, true) : undefined}
        repeat={() => startPractice()} choose={() => setPhase("setup")} history={() => setView("history")}/>
    ) : (
      <div className="setup student-home">
        {cloudUser && !student && <label className="owner-student-select">Student
          <select value={selectedStudentId} onChange={event => selectStudent(event.target.value)}>
            {cloudStudents.map(value => <option key={value.id} value={value.id}>{value.name}{isAdmin && value.ownerEmail ? ` — ${value.ownerEmail}` : ""}</option>)}
          </select>
        </label>}
        {(!progressReady || syncMessage) && loadStatus}
        {progressReady && <PracticeSetup
          name={activeStudent?.name ?? localUserName} operation={operation} setOperation={setOperation}
          summary={subjectSummary} progress={automaticity} questionCount={questionCount} setQuestionCount={setQuestionCount}
          showProgress={() => setView("progress")} selected={practiceFactIds}
          focus={worstFactCount} setFocus={count => setWorstFactCounts(current => ({ ...current, [operation]: count }))}
          onChange={next => {
            setWorstFactCounts(current => ({ ...current, [operation]: null }));
            setSelectedFacts(current => ({ ...current, [operation]: next }));
          }}
          historyLoaded={historyLoaded} historyError={historyError} rankedCount={rankedFacts.length}
          retryHistory={() => setRetryHistory(n => n + 1)}
          speechSupported={speechSupported} voiceStatus={numberSpeechStatus} retryVoice={() => void enableNumberSpeech()}
          endSaved={() => finishSession("Unfinished round saved.")}
          start={() => startPractice()} challenge={(cards, challengeKey) => startPractice(false, { cards, challengeKey })}/>}
      </div>
    )}
  </AppFrame>;
}
