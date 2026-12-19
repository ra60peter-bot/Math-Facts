// One-time microphone checks use the active practice engine and parser.
// No student result is recorded by this adapter.
import { NumberSpeechRecognition, prepareNumberSpeech } from "./number-speech";
import { prepareSafariNumberAudio, releaseSafariNumberAudio } from "./safari-number-audio";
import { addNumberHints, readNumberResult } from "./speech-results";
import { SPEECH_RESULT_GRACE_MS, type BrowserSpeechRecognition } from "./browser-speech";
import type { VoiceMode } from "./practice-preferences";
import { TIMEOUT_MS } from "./learning";

export type VoiceAttemptOptions = {
  engine?: VoiceMode;
  // Keep the question hidden until this callback. Reveal it in a display frame,
  // then call markShown with performance.now() immediately after the DOM commit.
  onReady: (markShown: (timestamp?: number) => void) => void;
  onTranscript: (text: string) => void;
  onProcessing?: () => void;
  onAnswer: (value: number, heard: string, responseMs: number | null) => void;
  onFailure: (message: string) => void;
  maxWaitMs?: number;
  calibration?: boolean;
};

export type VoiceAttemptHandle = { cancel(): void };
type AttemptHandle = VoiceAttemptHandle;
let activeAttempt: AttemptHandle | null = null;

export const prepareVoice = prepareNumberSpeech;

// Call synchronously from Start / Repeat / Retry / microphone-test clicks.
// Desktop/Android Chromium keeps the production engine's existing audio setup.
export function unlockVoice(): void {
  prepareSafariNumberAudio();
}

export function releaseVoiceAudio(): void {
  activeAttempt?.cancel();
  releaseSafariNumberAudio();
}

export function startVoiceAttempt(options: VoiceAttemptOptions): AttemptHandle {
  activeAttempt?.cancel();
  const engine = options.engine ?? "numbers";
  const Recognition = engine === "numbers" ? NumberSpeechRecognition : window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Recognition) {
    options.onFailure("Speech recognition is unavailable in this browser.");
    return { cancel() {} };
  }
  const recognition: BrowserSpeechRecognition = new Recognition();
  if (engine === "local") recognition.processLocally = true;
  recognition.lang = "en-US";
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 5;
  let hints = addNumberHints(recognition, window.SpeechRecognitionPhrase);
  let retryWithoutHints = false;
  const answerWindowMs = options.maxWaitMs ?? (options.calibration ? 10000 : TIMEOUT_MS);
  let active = true;
  let captureReady = false;
  let questionShownAt: number | null = null;
  let latestTranscript = "";
  let draining = false;
  let readyTimer: number | undefined;
  let answerTimer: number | undefined;
  let drainTimer: number | undefined;

  const clearTimers = () => {
    window.clearTimeout(readyTimer);
    window.clearTimeout(answerTimer);
    window.clearTimeout(drainTimer);
  };
  const handle: AttemptHandle = {
    cancel() {
      if (!active) return;
      active = false;
      clearTimers();
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.onaudiostart = null;
      recognition.abort();
      if (activeAttempt === handle) activeAttempt = null;
    },
  };
  activeAttempt = handle;

  const fail = (message: string) => {
    if (!active) return;
    handle.cancel();
    options.onFailure(message);
  };
  const noAnswer = () => fail(latestTranscript
    ? "I heard words, but not a complete number. Please try saying your answer again. Nothing was scored."
    : "I did not catch an answer. Please try the microphone again. Nothing was scored.");
  const stopAndDrain = () => {
    if (!active || draining) return;
    draining = true;
    options.onProcessing?.();
    if (!active) return;
    // stop(), rather than abort(), flushes a short word that is still buffered.
    // Only a final transcript can finish the attempt; an interim prefix such
    // as 'one' must not be graded while 'one hundred eight' is still decoding.
    drainTimer = window.setTimeout(noAnswer, SPEECH_RESULT_GRACE_MS);
    try { recognition.stop(); }
    catch { fail("The microphone stopped unexpectedly. Please retry. Nothing was scored."); }
  };

  recognition.onaudiostart = () => {
    if (!active || captureReady) return;
    captureReady = true;
    window.clearTimeout(readyTimer);
    // Also bound a cancelled/hidden render so an unmarked question never leaves
    // microphone capture open indefinitely.
    readyTimer = window.setTimeout(() => fail("The question could not start. Please retry. Nothing was scored."), 10000);
    options.onReady((timestamp = performance.now()) => {
      if (!active || questionShownAt !== null) return;
      const now = performance.now();
      // The caller and the recognizer must use the same monotonic clock.
      questionShownAt = Number.isFinite(timestamp) && timestamp >= 0 && timestamp <= now + 10 ? timestamp : now;
      recognition.beginAnswerWindow?.(questionShownAt);
      window.clearTimeout(readyTimer);
      answerTimer = window.setTimeout(stopAndDrain, Math.max(0, answerWindowMs - (now - questionShownAt)));
    });
  };
  recognition.onresult = event => {
    if (!active || questionShownAt === null || !event.results.length) return;
    const { transcript, value } = readNumberResult(event.results);
    if (!transcript) return;
    latestTranscript = transcript;
    options.onTranscript(transcript);
    if (!active) return; // A caller may cancel after seeing a transcript.
    const lastSegment = event.results[event.results.length - 1];
    if (!lastSegment?.isFinal || value === null) return;

    const measured = Number.isFinite(event.speechStartedAt) ? event.speechStartedAt! - questionShownAt : NaN;
    // Word alignment is an acoustic estimate. A zero/early/missing boundary is
    // explicitly untimed; transcript-arrival delay must not become recall time.
    const responseMs = !options.calibration && measured >= 50 && measured <= answerWindowMs
      ? Math.round(measured)
      : null;
    handle.cancel();
    options.onAnswer(value, transcript, responseMs);
  };
  recognition.onerror = event => {
    if (event.error === "phrases-not-supported" && hints && !draining) {
      recognition.phrases = [];
      hints = false;
      retryWithoutHints = true;
      return;
    }
    const messages: Record<string, string> = {
      "not-allowed": "Microphone access is blocked. Allow the microphone for this site, then retry. Nothing was scored.",
      "audio-capture": "The microphone could not open. Check your selected microphone, then retry. Nothing was scored.",
      "audio-interrupted": "The browser interrupted the microphone. Retry to reconnect it. Nothing was scored.",
      "number-decoder": "Number recognition stopped. Please retry. Nothing was scored.",
    };
    fail(messages[event.error] ?? "The microphone stopped. Please retry. Nothing was scored.");
  };
  recognition.onend = () => {
    if (!active) return;
    if (retryWithoutHints && !draining) {
      retryWithoutHints = false;
      try { recognition.start(); } catch { fail("The microphone did not start. Please retry."); }
      return;
    }
    // NumberSpeechRecognition emits any buffered final result before onend.
    // Never promote an unfinished interim transcript into a scored answer.
    if (!captureReady) fail("The microphone did not start. Please retry. Nothing was scored.");
    else noAnswer();
  };
  // Permission UI and audio startup do not consume the student's answer time.
  readyTimer = window.setTimeout(() => fail("The microphone did not start. Allow access and retry. Nothing was scored."), 15000);
  try { recognition.start(); }
  catch { fail("The microphone could not start. Please check microphone access and retry. Nothing was scored."); }
  return handle;
}
