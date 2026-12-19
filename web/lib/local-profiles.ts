import type { CloudProgress as Persisted } from "./cloud-progress";

export type LocalUser = { id: string; name: string; createdAt: string };
export const STORAGE_KEY = "math-facts-web-local-progress";
export const VOICE_MAPPINGS_KEY = "math-facts-web-voice-mappings";
export type DeletedLocalUser = LocalUser & { deletedAt: string };
export const LOCAL_DELETED_USERS_KEY = "math-facts-web-deleted-users";
export const LOCAL_USERS_KEY = "math-facts-web-local-users";
export const LOCAL_ACTIVE_USER_KEY = "math-facts-web-active-user";
export const ACTIVE_STUDENT_KEY = "math-facts-web-active-student";
export const DEFAULT_LOCAL_USER: LocalUser = { id: "local-default", name: "Local learner", createdAt: "" };

export function progressStorageKey(ownerId: string) {
  return `${STORAGE_KEY}:${ownerId}`;
}

export function readProgress(ownerId: string): Persisted {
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

export function voiceMappingsStorageKey(ownerId: string) {
  return `${VOICE_MAPPINGS_KEY}:${ownerId}`;
}

export function readVoiceMappings(ownerId: string) {
  try {
    const stored = localStorage.getItem(voiceMappingsStorageKey(ownerId))
      ?? (ownerId === DEFAULT_LOCAL_USER.id ? localStorage.getItem(`${VOICE_MAPPINGS_KEY}:local`) : null);
    return JSON.parse(stored ?? "{}") as Record<string, number>;
  }
  catch { return {}; }
}

export function readLocalUsers() {
  try {
    const users = JSON.parse(localStorage.getItem(LOCAL_USERS_KEY) ?? "[]") as LocalUser[];
    return users.length ? users : [DEFAULT_LOCAL_USER];
  } catch {
    return [DEFAULT_LOCAL_USER];
  }
}
