"use client";

import { FormEvent, Fragment, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { flushSync } from "react-dom";
import type { User } from "@supabase/supabase-js";
import { FactCard, answerFor, makeCards } from "../lib/cards";
import { loadVoiceMappings, queueProgressWrite, rememberUploadedSessions } from "../lib/cloud-progress";
import { compactProgress } from "../lib/compact-progress";
import { PracticeSync } from "../lib/practice-sync";
import { distinctSessions } from "../lib/progress-checkpoint";
import { loadPracticeHistory, forgetHistorySession } from "../lib/practice-history";
import { AUTOMATICITY_CONFIG } from "../lib/automaticity-config";
import { createAutomaticProgress, startAutomaticSession, resumeAutomaticSession, endAutomaticSession, selectNextQuestion, presentQuestion, applyAttemptResult, beginAnswerExposure, endAnswerExposure, getProgressSummary, pauseAutomaticSession, type AutomaticProgress, type AttemptEvent, type Selection } from "../lib/automaticity";
import { LocalSpeechStatus, prepareLocalSpeech } from "../lib/local-speech";
import type { BrowserSpeechRecognition, BrowserSpeechRecognitionEvent, BrowserSpeechRecognitionErrorEvent } from "../lib/browser-speech";
import { SPEECH_RESULT_GRACE_MS } from "../lib/browser-speech";
import { addNumberHints, readNumberResult } from "../lib/speech-results";
import { ProfileGate, ProfileContext, type AccessStudent } from "./profile-gate";
import { accessRequest } from "../lib/access-client";
import { SpeechTest } from "./speech-test";
import { MasteryProgress } from "./mastery-progress";
import { MicrophoneCheck } from "./microphone-check";
import { RecentlyDeleted } from "./recently-deleted";
import { ManagedStudents } from "./managed-students";
import { BrandLogo } from "./brand-logo";
import { RoundHighlights } from "./round-highlights";
import { StudentAvatar } from "./student-avatar";
import { PracticeDialog } from "./practice-dialog";
import { defaultPreferences, readPreferences, PREFERENCES_KEY, microphoneConfirmed, readVoiceMode, saveVoiceMode } from "../lib/practice-preferences";
import { hasComparableTime, isCorrectAttempt, isTimeout, practiceMetrics, responseSeconds } from "../lib/practice-metrics";
import { rankWorstFacts, WORST_FACT_OPTIONS } from "../lib/worst-facts";
import { CurrentUser } from "./current-user";
import { HistoryProgress } from "./history-progress";
import { SessionCelebration } from "./session-celebration";
import { chooseCelebration, prepareCelebrationAudio, shouldCelebrate, type CelebrationChoice } from "../lib/celebration";
import { NumberSpeechRecognition, prepareNumberSpeech } from "../lib/number-speech";
import { needsPersistentNumberAudio, prepareSafariNumberAudio, releaseSafariNumberAudio } from "../lib/safari-number-audio";
import { HistorySort, historyResult, sortHistoryAttempts } from "../lib/history-sort";
import { CardState, Operation, TIMEOUT_MS, defaultState, updateCardState } from "../lib/learning";
import { isNumberPrefix, normalizeSpokenPhrase, parseSpokenNumber } from "../lib/number-parser";
import { hasSupabaseConfig, supabaseBrowser } from "../lib/supabase-browser";

type View = "practice" | "history" | "progress" | "students" | "users" | "microphone";
type Phase = "setup" | "practice" | "results" | "mic-check";
type Attempt = { id: string; fact: string; operation: Operation; correct: boolean; answerCorrect: boolean; responseMs: number; heard: string; at: string; audit?: AttemptEvent };
type SavedSession = { id: string; operation: Operation; startedAt: string; endedAt: string; attempts: Attempt[] };
type Persisted = { states: Record<string, CardState>; sessions: SavedSession[]; automaticity?: AutomaticProgress | null };
type PendingWrong = { card: FactCard; transcript: string; attemptId: string; previousState?: CardState };
type AccountRole = "admin" | "user";
type AccountProfile = { id: string; email: string; displayName: string | null; role: AccountRole; status: "active" | "blocked" };
type StudentProfile = { id: string; ownerId: string; name: string; createdAt: string; ownerEmail?: string };
type ManagedUser = AccountProfile & { studentCount: number; sessionCount: number };
type LocalUser = { id: string; name: string; createdAt: string };
const STORAGE_KEY = "math-facts-web-local-progress";
const VOICE_MAPPINGS_KEY = "math-facts-web-voice-mappings";
type DeletedLocalUser = LocalUser & { deletedAt: string };
const LOCAL_DELETED_USERS_KEY = "math-facts-web-deleted-users";
const LOCAL_USERS_KEY = "math-facts-web-local-users";
const LOCAL_ACTIVE_USER_KEY = "math-facts-web-active-user";
const ACTIVE_STUDENT_KEY = "math-facts-web-active-student";
const DEFAULT_LOCAL_USER: LocalUser = { id: "local-default", name: "Local learner", createdAt: "" };
const QUESTION_COUNT_OPTIONS = [10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100];

function operationLabel(operation: Operation) {
  if (operation === "add") return "Addition";
  if (operation === "sub") return "Subtraction";
  return "Multiplication";
}

function operationSymbol(operation: Operation) {
  if (operation === "add") return "+";
  if (operation === "sub") return "−";
  return "×";
}

function operationWord(operation: Operation) {
  if (operation === "add") return "plus";
  if (operation === "sub") return "minus";
  return "times";
}

function progressStorageKey(ownerId: string) {
  return `${STORAGE_KEY}:${ownerId}`;
}

function readProgress(ownerId: string): Persisted {
  try {
    const stored = localStorage.getItem(progressStorageKey(ownerId))
      ?? (ownerId === DEFAULT_LOCAL_USER.id ? localStorage.getItem(STORAGE_KEY) : null);
    const saved = JSON.parse(stored ?? "") as Persisted;
    return {
      states: saved.states ?? {},
      automaticity: saved.automaticity ?? null,
      sessions: (saved.sessions ?? []).map((session) => ({
        ...session,
        attempts: session.attempts.map((attempt) => {
          const answerCorrect = attempt.answerCorrect ?? attempt.correct;
          return { ...attempt, correct: answerCorrect, answerCorrect };
        }),
      })),
    };
  }
  catch { return { states: {}, sessions: [] }; }
}

function voiceMappingsStorageKey(ownerId: string) {
  return `${VOICE_MAPPINGS_KEY}:${ownerId}`;
}

function readVoiceMappings(ownerId: string) {
  try {
    const stored = localStorage.getItem(voiceMappingsStorageKey(ownerId))
      ?? (ownerId === DEFAULT_LOCAL_USER.id ? localStorage.getItem(`${VOICE_MAPPINGS_KEY}:local`) : null);
    return JSON.parse(stored ?? "{}") as Record<string, number>;
  }
  catch { return {}; }
}

function readLocalUsers() {
  try {
    const users = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) ?? "[]") as LocalUser[];
    return users.length ? users : [DEFAULT_LOCAL_USER];
  } catch {
    return [DEFAULT_LOCAL_USER];
  }
}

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
  const [, setStates] = useState<Record<string, CardState>>({});
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  const rankedFacts = useMemo(() => historyLoaded && (phase === "setup" || phase === "mic-check")
    ? rankWorstFacts(operation, sessions, automaticity) : [], [phase, operation, sessions, automaticity, historyLoaded]);
  const worstFactCount = worstFactCounts[operation];
  const practiceFactIds = worstFactCount === null ? selectedFacts[operation]
    : new Set(rankedFacts.slice(0, worstFactCount).map(item => item.card.id));
  const [current, setCurrent] = useState<FactCard | null>(null);
  const [progress, setProgress] = useState(0);
  const [heard, setHeard] = useState("");
  const [speechReport, setSpeechReport] = useState("");
  const [listenState, setListenState] = useState("");
  const [result, setResult] = useState<{ text: string; tone: "good" | "slow" | "wrong" | "neutral"; correctAnswer?: number } | null>(null);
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
  const attemptsRef = useRef<Attempt[]>([]);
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
    automaticityRef.current = null;
    beforeAnswerRef.current = null;
    selectionRef.current = null;
    setAutomaticity(null);
    setSessions([]);
    attemptsRef.current = [];
    if (!loadFor) return;
    const id = loadFor;
    const saved = readProgress(id);
    const restore = (data: Persisted) => {
      if (cancelled) return;
      const auto = data.automaticity?.learnerId === id
        ? compactProgress(data.automaticity)
        : createAutomaticProgress(id, [...makeCards("add"), ...makeCards("sub"), ...makeCards("mul")], data.states, Intl.DateTimeFormat().resolvedOptions().timeZone);
      automaticityRef.current = auto; setAutomaticity(auto);
      statesRef.current = data.states; setStates(data.states); setSessions(data.sessions);
      setOperation(auto.session?.operation ?? "add"); setQuestionCount(auto.session?.targetCount ?? 50);
      setWorstFactCounts({ add: null, sub: null, mul: null });
      setSelectedFacts({
        add: new Set(auto.session?.operation === "add" ? auto.session.factIds : makeCards("add").map(c => c.id)),
        sub: new Set(auto.session?.operation === "sub" ? auto.session.factIds : makeCards("sub").map(c => c.id)),
        mul: new Set(auto.session?.operation === "mul" ? auto.session.factIds : makeCards("mul").map(c => c.id)),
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
    setStates(nextStates);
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
      setResult({ text: timingReliable ? `Answer unclear · ${responseSeconds(responseMs)} seconds` : "Answer unclear", tone: "neutral" });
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
    if (comparable) { statesRef.current = { ...statesRef.current, [card.id]: nextState }; setStates(statesRef.current); }
    setHeard(transcript || "No answer heard"); setListenState("");
    const elapsed = !timingReliable && (confirmedWrong || responseMs < 50) ? " · Timing unavailable" : ` · ${responseSeconds(responseMs)} seconds${timingReliable ? "" : " (estimated)"}`;
    setResult(passed ? { text: `Correct!${elapsed}`, tone: "good" }
      : answerCorrect ? { text: comparable ? `Slow!${elapsed}` : `Correct!${elapsed}`, tone: comparable ? "slow" : "good" }
      : { text: `Wrong!${elapsed}`, tone: "wrong", correctAnswer: answerFor(card) });
    if (!comparable) setListenState(retryRef.current ? "Retry practice · no speed or mastery result" : "Answer recorded · timing unavailable");
    if (answerCorrect && preferences.successSound) {
      try { const context = new AudioContext(), tone = context.createOscillator(), gain = context.createGain(); tone.frequency.value = 660; gain.gain.setValueAtTime(.035, context.currentTime); gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .17); tone.connect(gain).connect(context.destination); tone.start(); tone.stop(context.currentTime + .18); tone.onended = () => void context.close(); } catch { /* Feedback never blocks practice. */ }
    }
    const attempt: Attempt = { id: audit.id, fact: `${card.a} ${operationSymbol(card.operation)} ${card.b}`, operation: card.operation, correct: answerCorrect, answerCorrect, responseMs, heard: transcript, at: new Date(audit.completedAt).toISOString(), audit };
    attemptsRef.current = [...attemptsRef.current, attempt];
    setProgress(next.session!.gradedCount);
    if (!answerCorrect) {
      next = beginAnswerExposure(next, card);
      if (!confirmedWrong) setPendingWrong({ card, transcript, attemptId: audit.id, previousState });
    }
    setWaitingForNext(!answerCorrect);
    if (answerCorrect) nextRef.current = window.setTimeout(advance, passed ? 1200 : 1800);
    persistAutomaticity(next);
  }, [advance, persistAutomaticity, stopListening, preferences]);

  const startListening = useCallback((card: FactCard) => {
    const Recognition = numberSpeechActiveRef.current ? NumberSpeechRecognition : window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) { setSpeechSupported(false); setListenState("Speech recognition is unavailable in this browser."); return; }
    stopListening();
    answerHandledRef.current = false;
    soundResponseMsRef.current = null;
    setQuestionReady(false);
    setHeard("");
    setResult(null);
    setListenState("Starting microphone…"); setRecognitionFailed(false);
    setSpeechReport("");
    const recognitionStartedAt = performance.now();
    const trace = [`Practice speech v4 · ${numberSpeechActiveRef.current ? "number engine (Vosk)" : localSpeechReadyRef.current ? "on-device" : "browser"}`, navigator.userAgent];
    const log = (message: string) => {
      if (trace.length >= 100) trace.splice(2, 1);
      trace.push(`${((performance.now() - recognitionStartedAt) / 1000).toFixed(3)}s ${message}`);
    };
    const recognition: BrowserSpeechRecognition = new Recognition();
    if (localSpeechReadyRef.current) recognition.processLocally = true;
    recognition.lang = "en-US";
    // Keep the recognizer open across short speech/silence boundaries. We own
    // the question deadline and stop it after an answer is committed.
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 5;
    let numberHints = addNumberHints(recognition, window.SpeechRecognitionPhrase);
    let retryWithoutHints = false;
    let latestTranscript = "";
    let latestNumberFinal = false;
    let latestResponseMs = TIMEOUT_MS;
    let firstNumberAt: number | null = null;
    let soundAt: number | null = null;
    let speechEnded = false;
    let ready = false;
    let revealScheduled = false;
    let emptyRestarts = 0;
    let drainingResult = false;
    const isActive = () => recognitionRef.current === recognition && !answerHandledRef.current;
    const fail = (message: string) => {
      if (!isActive()) return;
      setRecognitionFailed(true);
      log(`Not scored: ${message}`);
      recordInvalidRef.current(message);
      setSpeechReport(trace.join("\n"));
      stopListening();
      setResult(null);
      setListenState(message);
    };
    const finishUnrecognized = (transcript: string) => {
      if (!isActive()) return;
      const elapsed = soundResponseMsRef.current;
      handleResponse(card, transcript, null, elapsed ?? 0, elapsed !== null, "unrecognized");
    };
    const timeOut = () => {
      if (isActive()) handleResponse(card, "No answer within 5 seconds", null, TIMEOUT_MS);
    };
    const finish = () => {
      if (!isActive()) return;
      if (!latestTranscript) {
        timeOut();
        return;
      }
      const parsed = parseSpokenNumber(latestTranscript, voiceMappingsRef.current);
      // A numeric prefix can still be revised by either engine. Keep it in
      // the review prompt if decoding ended without a confirmed number.
      if (parsed === null || !latestNumberFinal) {
        finishUnrecognized(latestTranscript);
        return;
      }
      const onset = soundResponseMsRef.current;
      if (onset === null) {
        // Keep the understood answer. An unavailable acoustic boundary must
        // not invent a zero time; transcript arrival is an explicit estimate.
        latestResponseMs = Math.min(Math.max(0, Math.round((firstNumberAt ?? performance.now()) - questionStartRef.current)), TIMEOUT_MS);
        log("Speech onset unavailable; response time estimated from first numeric transcript");
      }
      handleResponse(card, latestTranscript, parsed, onset ?? latestResponseMs, onset !== null);
      if (onset === null) setListenState("Answer recorded · timing unavailable");
    };
    const flushRecognition = () => {
      if (!isActive()) return;
      drainingResult = true;
      log("Stop audio capture and wait for the buffered transcript");
      setListenState("Finishing recognition…");
      timeoutRef.current = window.setTimeout(finish, SPEECH_RESULT_GRACE_MS);
      try { recognition.stop(); } catch { fail("Microphone stopped unexpectedly. Tap Mic to retry. No answer was scored."); }
    };
    const answerDeadline = () => {
      if (!isActive()) return;
      // The local decoder reports reliable speech onset only WITH the final
      // result. Even a quiet answer with no interim text must be flushed.
      if (!recognition.usesWordTiming && !latestTranscript && soundAt === null && soundResponseMsRef.current === null) {
        timeOut();
        return;
      }
      // Allow a number already in progress to finish. This is bounded from
      // the first signal and never restarts the five-second answer clock.
      const start = soundResponseMsRef.current ?? (recognition.usesWordTiming ? soundAt : null);
      const remaining = start === null ? 0 : start + 1200 - (performance.now() - questionStartRef.current);
      if (!speechEnded && remaining > 0) {
        setListenState("Listening — finishing your answer…");
        timeoutRef.current = window.setTimeout(flushRecognition, remaining);
      } else flushRecognition();
    };
    recognition.onstart = () => {
      if (isActive()) log("Recognition started");
      if (isActive() && !ready) setListenState("Opening microphone — wait for the question…");
    };
    // Service start is not proof that microphone capture has started. Reveal
    // the question only on audiostart so a quick single syllable is not lost
    // in the gap between those two events.
    recognition.onaudiostart = () => {
      if (!isActive() || ready || revealScheduled) return;
      revealScheduled = true;
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
      // Snapshotting and persisting a long history can block the main thread.
      // Finish it while the question is still hidden, before the reveal frame.
      recordPresentationRef.current();
      log("Audio capture started; waiting for question display frame");
      window.requestAnimationFrame(() => {
        if (!isActive() || ready) return;
        // Commit the visible question in this display frame, rather than
        // timing from a queued React state update or microphone startup.
        flushSync(() => setQuestionReady(true));
        questionStartRef.current = performance.now();
        recognition.beginAnswerWindow?.(questionStartRef.current);
        ready = true;
        log("Question revealed; five-second timer started");
        if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
        setListenState("Listening — say your answer");
        timeoutRef.current = window.setTimeout(answerDeadline, TIMEOUT_MS);
      });
    };
    recognition.onsoundstart = () => {
      if (isActive() && ready && !drainingResult) {
        const elapsed = performance.now() - questionStartRef.current;
        if (elapsed <= TIMEOUT_MS) soundAt ??= elapsed;
        log("Sound detected");
      }
    };
    recognition.onspeechstart = () => {
      if (isActive() && ready && !drainingResult && soundResponseMsRef.current === null) {
        const elapsed = performance.now() - questionStartRef.current;
        if (elapsed > TIMEOUT_MS) { timeOut(); return; }
        soundAt ??= elapsed;
        if (elapsed < 50) { log("Early speech event ignored for timing"); return; }
        soundResponseMsRef.current = Math.round(elapsed);
        log("Speech detected");
      }
    };
    recognition.onspeechend = () => {
      // A silence boundary is not a final answer. Leave the recognizer open
      // for the decoder to finish, or for the learner to repeat a short word.
      if (isActive() && ready && !drainingResult) { speechEnded = true; log("Speech boundary (still listening)"); setListenState("Listening — recognizing your answer…"); }
    };
    recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
      if (!isActive() || !ready || !event.results.length) return;
      const { transcript, value: parsedNumber } = readNumberResult(event.results, voiceMappingsRef.current);
      log(`Combined: ${JSON.stringify(transcript)} → ${parsedNumber ?? "no single number"}`);
      for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
        const segment = event.results[i];
        for (let j = 0; j < segment.length; j += 1) log(`Segment ${i + 1} ${segment.isFinal ? "final" : "interim"}, choice ${j + 1}: ${JSON.stringify(segment[j].transcript)}`);
      }
      // An empty browser result is not an answer. Keep listening within the
      // original deadline, and don't erase a number already heard.
      if (!transcript) return;
      if (parsedNumber !== null && firstNumberAt === null) firstNumberAt = performance.now();
      if (recognition.usesWordTiming && Number.isFinite(event.speechStartedAt)) {
        const onset = event.speechStartedAt!;
        // Word boundaries are estimates. Do not reject an understood answer
        // because of a clock/boundary mismatch, or turn it into a zero score.
        const measured = onset - questionStartRef.current;
        if (measured > TIMEOUT_MS) { timeOut(); return; }
        soundResponseMsRef.current = measured >= 50 ? Math.round(measured) : null;
        if (measured < 50) log("Zero/early word boundary rejected as a reliable response time");
      }
      latestResponseMs = soundResponseMsRef.current ?? Math.min(Math.round(performance.now() - questionStartRef.current), TIMEOUT_MS);
      latestTranscript = transcript;
      latestNumberFinal = Boolean(event.results[event.results.length - 1]?.isFinal && parsedNumber !== null);
      setHeard(transcript);
      // "Final" can mark only a segment such as "the answer is". Keep
      // listening until a number arrives; a finalized prefix is not wrong.
      const final = event.results[event.results.length - 1]?.isFinal;
      if (final && parsedNumber !== null) {
        finish();
      } else if (final && !/^(?:(?:the |my |your )?answer(?: is)?|(?:it|that) (?:is|s))$/.test(normalizeSpokenPhrase(transcript))) {
        finishUnrecognized(transcript);
      } else {
        // Show feedback alongside the live transcript. Do not stop recognition or
        // save an attempt yet: a partial "twenty" can still become "twenty eight".
        const correct = parsedNumber === answerFor(card) && !isNumberPrefix(parsedNumber);
        const elapsed = ` · ${responseSeconds(latestResponseMs)} seconds`;
        const awaitingTiming = retryRef.current || soundResponseMsRef.current === null;
        // A partial "one" can still become "one oh eight". Only a completed
        // answer may show Wrong; matching interim answers stay responsive.
        setResult(!correct ? null : awaitingTiming
          ? { text: "Correct!", tone: "good" }
          : { text: `${latestResponseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs ? "Correct!" : "Slow!"}${elapsed}`, tone: latestResponseMs <= AUTOMATICITY_CONFIG.automaticityTargetMs ? "good" : "slow" });
        if (!correct) setListenState("Listening — finishing your answer…");
      }
    };
    recognition.onnomatch = (event) => {
      if (!isActive() || !ready) return;
      const transcript = event.results ? Array.from({ length: event.results.length }, (_, i) => event.results?.[i][0]?.transcript ?? "").join(" ").trim() : "";
      finishUnrecognized(transcript || latestTranscript);
    };
    recognition.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
      if (!isActive()) return;
      log(`Recognition error: ${event.error}`);
      if (event.error === "phrases-not-supported" && numberHints) {
        recognition.phrases = [];
        numberHints = false;
        retryWithoutHints = true;
        return;
      }
      if (event.error === "no-speech") return;
      if (recognition.processLocally && (event.error === "language-not-supported" || event.error === "service-not-allowed")) {
        localSpeechReadyRef.current = false;
        setLocalSpeechStatus("failed");
        fail("On-device speech is unavailable. Tap Mic to retry with browser speech.");
        return;
      }
      const messages: Record<string, string> = {
        "not-allowed": "Allow microphone access, then tap Mic to retry.",
        "service-not-allowed": "Speech recognition is blocked by this browser. Check its permissions.",
        "audio-capture": "No microphone found. Connect one, then tap Mic to retry.",
        "audio-interrupted": "The browser interrupted the microphone. Tap Mic to reconnect. No answer was scored.",
        "network": "Speech service connection failed. Check your connection, then tap Mic.",
        "number-decoder": "Number recognition stopped. Tap Mic to retry, or switch recognition mode in practice setup.",
      };
      fail(messages[event.error] ?? "Speech recognition stopped. Tap Mic to retry.");
    };
    recognition.onend = () => {
      if (!isActive()) return;
      log("Recognition ended");
      if (retryWithoutHints && !drainingResult) {
        retryWithoutHints = false;
        try { recognition.start(); } catch { fail("Microphone stopped. Tap Mic to retry."); }
        return;
      }
      if (!ready) fail("Microphone did not start. Tap Mic to retry.");
      else if (drainingResult) finish();
      else if (parseSpokenNumber(latestTranscript, voiceMappingsRef.current) !== null) finish();
      else if (emptyRestarts < 2 && performance.now() - questionStartRef.current < TIMEOUT_MS) {
        emptyRestarts += 1;
        setListenState("Listening — please repeat your answer");
        // Reuse the original question start and deadline: recovery must not
        // give extra answer time or record a second attempt.
        try { recognition.start(); }
        catch { fail("Microphone stopped. Tap Mic to retry."); }
      } else { setListenState("Waiting for your answer…"); }
    };
    recognitionRef.current = recognition;
    // Startup failures do not count as a student's answer or consume answer time.
    timeoutRef.current = window.setTimeout(() => fail("Microphone did not start. Tap Mic to retry."), TIMEOUT_MS);
    try { recognition.start(); }
    catch { fail("Microphone could not start. Tap Mic to retry."); }
  }, [handleResponse, stopListening]);
  useEffect(() => { startListeningRef.current = startListening; }, [startListening]);

  const startPractice = (checked = false) => {
    if (!speechSupported || numberSpeechStatus === "loading" || !progressReady || !automaticityRef.current) return;
    // Repeat preserves the completed round's exact facts. A new targeted round
    // recomputes the weakest facts using the student's latest saved results.
    const chosenIds = phase === "results" ? selectedFacts[operation] : practiceFactIds;
    const cards = makeCards(operation).filter(card => chosenIds.has(card.id));
    if (!cards.length) return;
    if (!checked && !microphonePassedRef.current && !microphoneConfirmed()) { setPhase("mic-check"); return; }
    if (preferences.celebrationSound) prepareCelebrationAudio();
    if (numberSpeechActiveRef.current) prepareSafariNumberAudio();
    setCelebrating(null);
    const previous = automaticityRef.current;
    const next = previous.session && previous.session.status !== "ended"
      ? resumeAutomaticSession(previous)
      : startAutomaticSession(previous, { id: crypto.randomUUID(), operation, cards, targetCount: questionCount });
    setOperation(next.session!.operation); setQuestionCount(next.session!.targetCount);
    setSelectedFacts(current => ({ ...current, [next.session!.operation]: new Set(next.session!.factIds) }));
    persistAutomaticity(next);
    attemptsRef.current = sessionRecord(next)?.attempts ?? [];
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
    const audit = next.events.at(-1)!;
    attemptsRef.current = attemptsRef.current.map(a => a.id === audit.id ? { ...a, audit } : a);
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
  const selectedCount = allCards.filter((card) => (phase === "results" ? selectedFacts[operation] : practiceFactIds).has(card.id)).length;

  const subjectSummary = useMemo(() => view === "practice" && phase === "setup" && automaticity
    ? getProgressSummary(automaticity, allCards) : null, [view, phase, automaticity, allCards]);
  const currentSession = phase === "results" && progressReady ? completedRound : null;
  const roundMetrics = currentSession ? practiceMetrics(currentSession.attempts) : null;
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
    <p className="muted">Response times always appear after each answer and in History. Celebrations last eight seconds, with five tunes and five scenes mixed independently.</p>
    <button className="button primary" onClick={() => setComfortOpen(false)}>Done</button>
  </PracticeDialog>;
  if (view === "microphone" && !student) return <AppFrame {...frameProps}>{comfortDialog}<MicrophoneCheck key={voiceMode} engine={voiceMode} preparing={preparingVoice} troubleshooting onBack={() => setView("students")}/><details className="microphone-advanced"><summary>Recognition settings and diagnostics</summary>{microphoneSettings}{speechReport && <details className="speech-test"><summary>Last practice recognition report</summary><textarea readOnly rows={8} value={speechReport} aria-label="Last recognition report"/></details>}</details></AppFrame>;
  if (phase === "mic-check" && view === "practice") return <AppFrame {...frameProps}>{comfortDialog}<MicrophoneCheck key={voiceMode} engine={voiceMode} preparing={preparingVoice} onBack={() => setPhase("setup")} onContinue={() => { microphonePassedRef.current = true; startPractice(true); }}/></AppFrame>;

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
    const historyReady = !cloudUser || (progressReady && historyLoaded && automaticity?.learnerId === selectedStudentId);
    return <AppFrame {...frameProps}>{comfortDialog}
      <div className="topbar"><div><h1>{view === "progress" ? "See your progress" : "Your practice history"}</h1><p className="muted">{cloudUser ? `Showing sessions, including early exits, for ${activeStudent?.name ?? "the selected student"}.` : `Showing sessions, including early exits, for ${historyStudent?.name ?? "this learner"} on this device.`}</p></div></div>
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
      {historyError ? <p className="notice" role="alert">{historyError} <button className="button secondary" onClick={() => setRetryHistory(n => n + 1)}>Retry history</button></p> : !progressReady && cloudUser ? loadStatus : !historyReady ? <p className="notice" role="status">Loading this student’s history and progress…</p> : <HistoryProgress initialOperation={view === "progress" ? operation : undefined} initialTab={view === "progress" ? "report" : "sessions"} onPractice={!cloudUser && historyLocalUserId !== progressOwnerId ? undefined : card => { setOperation(card.operation); setWorstFactCounts(current => ({ ...current, [card.operation]: null })); setSelectedFacts(current => ({ ...current, [card.operation]: new Set([card.id]) })); setPhase("setup"); setView("practice"); }} key={`${view}:${cloudUser ? selectedStudentId : historyLocalUserId}`} name={cloudUser ? activeStudent?.name ?? "Student" : historyStudent?.name ?? "Learner"} sessions={historySessions} progress={cloudUser ? automaticity : localHistory?.automaticity}>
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
        <div className="progress">{progress} of {questionCount} answered</div>
        <div className="round-actions"><button className="button secondary" onClick={pausePractice}>Ⅱ Pause</button><button className="button danger end-round" onClick={exitPractice}>End round early</button></div>
      </header>
      <div className="round-track" role="progressbar" aria-label="Questions answered" aria-valuemin={0} aria-valuemax={questionCount} aria-valuenow={progress}><span style={{ width: `${Math.min(100, progress / questionCount * 100)}%` }}/></div>
      <section className="practice-focus" aria-label="Current question">
        <p className="eyebrow">{questionReady ? "Say just the answer" : "Wait for the microphone"}</p>
        <div className={`fact ${questionReady ? "" : "fact-preparing"}`}>{questionReady ? <>{current.a} {operationSymbol(current.operation)} {current.b}</> : "Get ready…"}</div>
        <div className="practice-feedback" aria-live="polite" aria-atomic="true">
          <div className={`result ${result?.tone ?? ""}`}>{result?.text ?? (questionReady ? "Say your answer aloud" : "Opening the microphone…")}</div>
          {result?.correctAnswer !== undefined && <div className="answer-reveal">{current.a} {operationSymbol(operation)} {current.b} = {result.correctAnswer}</div>}
          {pendingWrong && <><p>Heard: <strong>{pendingWrong.transcript || "No answer"}</strong></p><button className="text-button" onClick={allowPendingAnswer}>That’s not what I said</button></>}
          {result?.tone === "neutral" && <div className="answer-actions"><button className="button secondary" onClick={() => resolveUnrecognized(true)}>Mark wrong</button>{" "}<button className="button primary" onClick={() => resolveUnrecognized(false)}>Move on</button></div>}
          {waitingForNext && <div className="answer-actions"><button className="button primary" onClick={advance}>{progress >= questionCount ? "See results" : "Next question"}</button></div>}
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
    {phase === "results" && currentSession && roundMetrics ? (
      <div className="setup">
        {celebrating && <SessionCelebration choice={celebrating} onFinished={dismissCelebration} sound={preferences.celebrationSound} motion={preferences.motion} />}
        <p className="eyebrow">Practice counts</p><h1>Nice work showing up.</h1>
        {sessionNotice && <p className="notice">{sessionNotice}</p>}
        <p className="muted" role="status">{syncMessage || (connected ? "Your round is synced." : "Your round is saved on this device.")} {connected && syncMessage && syncMessage !== "Saving your round…" && <button className="text-button" onClick={() => syncRef.current?.sync()}>Retry sync</button>}</p>
        {completedSnapshot && <RoundHighlights progress={completedSnapshot} sessionId={currentSession.id}/>}
        <div className="round-reward-avatar"><StudentAvatar key={progressOwnerId} studentId={progressOwnerId} name={activeStudent?.name ?? localUserName ?? "Student"} progress={automaticity} editable/></div>
        <div className="stats">
          <Stat label="Correct answers" value={`${roundMetrics.correct} / ${roundMetrics.scored.length}`} />
          <Stat label="Questions" value={String(roundMetrics.scored.length)} />
          <Stat label="Spoken response average" value={roundMetrics.averageMs === null ? "—" : `${(roundMetrics.averageMs / 1000).toFixed(2)}s`} />
        </div>
        <div className="form-row">
          <button className="button primary" onClick={() => startPractice()} disabled={!speechSupported || numberSpeechStatus === "loading" || selectedCount === 0 || !progressReady} title="Practice again with the same student, operation, selected facts, and question count">Repeat this round →</button>
          <button className="button secondary" onClick={() => setPhase("setup")}>Choose other facts</button>
          <button className="button secondary" onClick={() => setView("history")}>View history</button>
        </div><p className="fine-print">Average based on {roundMetrics.timed.length} timed spoken {roundMetrics.timed.length === 1 ? "answer" : "answers"}. {roundMetrics.timeouts > 0 && <>{roundMetrics.timeouts} {roundMetrics.timeouts === 1 ? "timeout" : "timeouts"}. Timeouts count as wrong and stay out of the average. </>}Retries, disputed recognition, and uncertain timing do not earn speed or mastery credit.</p><details className="result-detail-panel"><summary>See every answer</summary><SessionHistory sessions={[currentSession]} initiallyExpanded/></details>
      </div>
    ) : (
      <div className="setup">
        <header className="practice-heading">
          <p className="eyebrow">A little practice, every day</p>
          <h1>Ready for a quick round{activeStudent?.name || localUserName ? `, ${activeStudent?.name ?? localUserName}` : ""}?</h1>
          <p className="muted">Choose your facts, then speak each answer aloud.</p>
        </header>
        {!speechSupported && <p className="notice">This app requires speech recognition. Use the latest Chrome or Edge on a laptop or desktop, then allow microphone access.</p>}

        {cloudUser && !student && <label className="owner-student-select">Student<select value={selectedStudentId} onChange={event => selectStudent(event.target.value)}>{cloudStudents.map(value => <option key={value.id} value={value.id}>{value.name}{isAdmin && value.ownerEmail ? ` — ${value.ownerEmail}` : ""}</option>)}</select></label>}
        {(!progressReady || syncMessage) && loadStatus}
        {progressReady && <>
        <div className="operation-tabs" aria-label="Operation">{(["add", "sub", "mul"] as Operation[]).map(op => <button key={op} aria-pressed={operation === op} onClick={() => setOperation(op)}><span>{operationSymbol(op)}</span>{operationLabel(op)}</button>)}</div>
        {progressReady && automaticity?.session && automaticity.session.status !== "ended" && <p className="notice">An unfinished round has {automaticity.session.gradedCount} completed answers. Resume keeps its original facts and question count. <button className="button secondary" onClick={() => finishSession("Unfinished round saved.")}>End saved round</button></p>}
        <section className="practice-builder">
          <div className="round-plan"><p className="eyebrow">Your next round</p><h2>{operationLabel(operation)}</h2><p className="muted">Build quick recall.<br/>Choose any facts, any time.</p>
            <label>Practice my worst facts<select value={worstFactCount ?? "manual"} aria-describedby="worst-facts-help" disabled={!progressReady || Boolean(automaticity?.session && automaticity.session.status !== "ended")} onChange={event => setWorstFactCounts(current => ({ ...current, [operation]: event.target.value === "manual" ? null : Number(event.target.value) }))}>
              <option value="manual">Choose facts myself</option>
              {WORST_FACT_OPTIONS.map(count => <option key={count} value={count} disabled={historyLoaded && !rankedFacts.length}>My worst {count} facts</option>)}
            </select></label>
            <p className="fine-print" id="worst-facts-help">{!historyLoaded && worstFactCount !== null ? (historyError || "Checking all your past answers…") : historyLoaded && !rankedFacts.length ? "Practice some facts first to discover which need the most work." : worstFactCount === null ? "Use your history to focus on mistakes, then slower correct answers." : `${Math.min(worstFactCount, rankedFacts.length)} ${operationLabel(operation).toLowerCase()} facts chosen from your history.${rankedFacts.length < worstFactCount ? ` Only ${rankedFacts.length} facts have recorded answers so far.` : ""} These answers count toward your usual progress.`}</p>
            {historyError && worstFactCount !== null && <button className="text-button" onClick={() => setRetryHistory(n => n + 1)}>Retry history</button>}
            {worstFactCount !== null && <details className="fine-print"><summary>How facts are chosen</summary><p>Recent mistakes come first, then slower correct answers. We use up to 10 recent first attempts per fact, with newer answers counting more. Retries and disputed recognition are excluded; uncertain times do not affect speed ranking. Unpracticed facts are not ranked. You can adjust the selection in the grid.</p></details>}
            <label>Round length<select value={questionCount} onChange={event => setQuestionCount(Number(event.target.value))}>{QUESTION_COUNT_OPTIONS.map(count => <option key={count} value={count}>{count} questions</option>)}</select></label>
            <div className="voice-plan"><strong>◉ Speak your answers</strong><p>Correct answers move on automatically. Review wrong answers at your own pace.<br/>Goal: start your answer within 1.50s.</p></div>
            <button className="button primary start-round" onClick={() => startPractice()} disabled={!speechSupported || numberSpeechStatus === "loading" || selectedCount === 0 || !progressReady}>{numberSpeechStatus === "loading" ? "Preparing voice…" : automaticity?.session && automaticity.session.status !== "ended" ? "Resume round" : "Start practice →"}</button>
            <p className="fine-print">{selectedCount ? `${selectedCount} facts selected · practice as much as you like` : "Choose at least one fact to begin."}</p>
            {numberSpeechStatus === "failed" && <p className="notice">Number recognition could not load. {speechSupported && "Browser recognition is available for practice. "}<button className="text-button" onClick={() => void enableNumberSpeech()}>Try again</button></p>}
          </div>
          <FactGrid operation={operation} selected={practiceFactIds} onChange={next => { setWorstFactCounts(current => ({ ...current, [operation]: null })); setSelectedFacts(current => ({ ...current, [operation]: next })); }}/>
        </section>
        <div className="subject-progress"><MasteryProgress score={subjectSummary?.score ?? 0} subject={operationLabel(operation)} studentName={activeStudent?.name ?? localUserName ?? "Student"} factCount={allCards.length} assessedCount={subjectSummary?.assessed ?? 0}/><button className="text-button" onClick={() => setView("progress")}>See my progress →</button></div>
        <p className="fine-print">{subjectSummary?.verified ?? 0} of {allCards.length} facts mastered through later spaced checks. Progress covers every fact in {operationLabel(operation).toLowerCase()}.</p>
        </>}
      </div>
    )}
  </AppFrame>;
}

function AppFrame({ children, view, onNavigate, onExit, isAdmin = false, accountName, avatarStudentId, avatarProgress, onPreferences }: { children: React.ReactNode; view: View; onNavigate: (view: View) => void; onExit: () => void; isAdmin?: boolean; accountName?: string; avatarStudentId?: string; avatarProgress?: AutomaticProgress | null; onPreferences?: () => void }) {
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
      <div className="account"><button className="text-button" onClick={onPreferences}>⚙ Make it comfortable</button><p>Small steps.<br/>Stronger recall.</p></div>
    </aside><main id="workspace" className="main">{children}</main>
  </div>;
}

function Stat({ label, value }: { label: string; value: string }) { return <div className="stat"><strong>{value}</strong><span className="muted">{label}</span></div>; }

function FactGrid({ operation, selected, onChange }: { operation: Operation; selected: Set<string>; onChange: (selected: Set<string>) => void }) {
  const cards = makeCards(operation);
  const rows = [...new Set(cards.map((card) => card.b))];
  const columns = [...new Set(cards.map((card) => card.a))];
  const keyFor = (row: number, column: number) => `${operation}-${column}-${row}`;
  const validKeys = new Set(cards.map((card) => card.id));
  const toggleKeys = (keys: string[]) => {
    const next = new Set(selected);
    const allSelected = keys.every((key) => next.has(key));
    keys.forEach((key) => allSelected ? next.delete(key) : next.add(key));
    onChange(next);
  };
  const allKeys = cards.map((card) => card.id);
  const description = operation === "add"
    ? "Single-digit addition: 1 through 9"
    : operation === "sub"
      ? "Subtraction: positive answers using 1 through 10"
      : "Multiplication: 2 through 12";

  return <section className="fact-selector" aria-labelledby="fact-selector-title"><div className="fact-selector-heading"><div><h2 id="fact-selector-title">Choose facts</h2><p className="muted">{description}</p></div><div className="selection-actions"><button className="button secondary" onClick={() => onChange(new Set(allKeys))}>Select all</button><button className="button secondary" onClick={() => onChange(new Set())}>Clear all</button></div></div><div className="fact-grid-scroll"><div className="fact-grid" style={{ gridTemplateColumns: `38px repeat(${columns.length}, minmax(24px, 1fr))` }}><AxisToggle label="All" keys={allKeys} selected={selected} onToggle={toggleKeys} />{columns.map((column) => <AxisToggle key={`column-${column}`} label={String(column)} keys={rows.map((row) => keyFor(row, column)).filter((key) => validKeys.has(key))} selected={selected} onToggle={toggleKeys} />)}{rows.map((row) => <div className="fact-grid-row" key={`row-${row}`} style={{ gridColumn: `1 / span ${columns.length + 1}`, gridTemplateColumns: `38px repeat(${columns.length}, minmax(24px, 1fr))` }}><AxisToggle label={String(row)} keys={columns.map((column) => keyFor(row, column)).filter((key) => validKeys.has(key))} selected={selected} onToggle={toggleKeys} />{columns.map((column) => { const key = keyFor(row, column); return validKeys.has(key) ? <label className="fact-cell" key={key} title={`${column} ${operationWord(operation)} ${row}`}><input type="checkbox" checked={selected.has(key)} onChange={() => toggleKeys([key])} /><span className="sr-only">{column} {operationWord(operation)} {row}</span></label> : <span className="fact-cell unavailable" aria-hidden="true" key={key} />; })}</div>)}</div></div><p className="grid-help">Top numbers = first number. Left numbers = second number. Select a row or column to choose a group.</p></section>;
}

function AxisToggle({ label, keys, selected, onToggle }: { label: string; keys: string[]; selected: Set<string>; onToggle: (keys: string[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedCount = keys.filter((key) => selected.has(key)).length;
  const allSelected = selectedCount === keys.length;
  useEffect(() => { if (inputRef.current) inputRef.current.indeterminate = selectedCount > 0 && !allSelected; }, [allSelected, selectedCount]);
  return <label className="axis-toggle" title={`${allSelected ? "Clear" : "Select"} ${label === "All" ? "all facts" : `all facts for ${label}`}`}><span>{label}</span><input ref={inputRef} type="checkbox" checked={allSelected} onChange={() => onToggle(keys)} /></label>;
}

function StudentManagement({ students, activeStudentId, accountId, onSelectStudent, onChanged }: { students: StudentProfile[]; activeStudentId: string; accountId: string; onSelectStudent: (studentId: string) => void; onChanged: () => Promise<void> }) {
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

function LocalUserManagement({ users, deletedUsers, onRestoreUser, activeUserId, onAddUser, onDeleteUser, onSelectUser }: { users: LocalUser[]; deletedUsers: DeletedLocalUser[]; onRestoreUser: (id: string) => void; activeUserId: string; onAddUser: (name: string) => void; onDeleteUser: (userId: string) => void; onSelectUser: (userId: string) => void }) {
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

function SessionHistory({ sessions, detailedDates = false, onDelete, initiallyExpanded = false }: { sessions: SavedSession[]; detailedDates?: boolean; onDelete?: (id: string) => Promise<void>; initiallyExpanded?: boolean }) {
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
                <td><span className={`attempt-result ${result}`}>{attempt.audit?.unrecognized ? "Unscored · answer unclear" : attempt.audit?.disputed ? "Unscored · recognition disputed" : result === "unscored" ? "Unscored" : !isCorrectAttempt(attempt) ? "Wrong" : !hasTime ? "Correct · unverified speed" : result === "slow" ? "Slow (correct)" : "Correct"}</span></td>
              </tr>;
            })}</tbody>
          </table>}
        </section></td></tr>}
      </Fragment>;
    })}</tbody></table></div>
  </>;
}
async function accountRequest(path: string, init: RequestInit = {}) {
  return accessRequest(path, init);
}

function UserManagement({ currentUserId }: { currentUserId: string }) {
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
