export const MICROPHONE_CONFIRMED_KEY = "math-facts-microphone-confirmed-v1";
export const PREFERENCES_KEY = "math-facts-comfort-v1";
const VOICE_MODE_KEY = "math-facts-voice-mode-v1";
export type VoiceMode = "numbers" | "local" | "browser";
export function readVoiceMode(): VoiceMode {
  try {
    const mode = localStorage.getItem(VOICE_MODE_KEY);
    return mode === "browser" || mode === "local" ? mode : "numbers";
  } catch { return "numbers"; }
}
export function saveVoiceMode(mode: VoiceMode) {
  try { localStorage.setItem(VOICE_MODE_KEY, mode); } catch { /* Keep the selection for this visit. */ }
}
export const defaultPreferences = { successSound: false, celebrationSound: true, motion: true };
export type PracticePreferences = typeof defaultPreferences;

export function microphoneConfirmed() {
  try { return localStorage.getItem(MICROPHONE_CONFIRMED_KEY) === "true"; } catch { return false; }
}
export function confirmMicrophone() {
  try { localStorage.setItem(MICROPHONE_CONFIRMED_KEY, "true"); return true; } catch { return false; }
}
export function readPreferences(): PracticePreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}");
    return Object.fromEntries(Object.entries(defaultPreferences).map(([key, value]) => [key, typeof saved[key] === "boolean" ? saved[key] : value])) as PracticePreferences;
  } catch { return defaultPreferences; }
}
