import { type RefObject, useCallback } from "react";
import { flushSync } from "react-dom";
import { type FactCard, answerFor } from "../lib/cards";
import { TIMEOUT_MS } from "../lib/learning";
import { timedCorrectFeedback } from "../lib/practice-metrics";
import { NumberSpeechRecognition } from "../lib/number-speech";
import type { BrowserSpeechRecognition, BrowserSpeechRecognitionEvent, BrowserSpeechRecognitionErrorEvent } from "../lib/browser-speech";
import { SPEECH_RESULT_GRACE_MS } from "../lib/browser-speech";
import { addNumberHints, readNumberResult } from "../lib/speech-results";
import { isNumberPrefix, normalizeSpokenPhrase, parseSpokenNumber } from "../lib/number-parser";

export type AnswerFeedback = { text: string; tone: "good" | "slow" | "wrong" | "neutral"; correctAnswer?: number };

type RecognitionOptions = {
  numberSpeechActiveRef: RefObject<boolean>;
  localSpeechReadyRef: RefObject<boolean>;
  answerHandledRef: RefObject<boolean>;
  retryRef: RefObject<boolean>;
  recognitionRef: RefObject<BrowserSpeechRecognition | null>;
  timeoutRef: RefObject<number | null>;
  soundResponseMsRef: RefObject<number | null>;
  questionStartRef: RefObject<number>;
  voiceMappingsRef: RefObject<Record<string, number>>;
  recordInvalidRef: RefObject<(reason: string) => void>;
  recordPresentationRef: RefObject<() => void>;
  setSpeechSupported: (value: boolean) => void;
  setQuestionReady: (value: boolean) => void;
  setRecognitionFailed: (value: boolean) => void;
  setListenState: (value: string) => void;
  setHeard: (value: string) => void;
  setSpeechReport: (value: string) => void;
  setLocalSpeechStatus: (value: "failed") => void;
  setResult: (value: AnswerFeedback | null) => void;
  handleResponse: (card: FactCard, transcript: string, parsed: number | null, ms: number,
    reliable?: boolean, decision?: "unrecognized") => void;
  stopListening: () => void;
};

export function useAnswerRecognition({
    numberSpeechActiveRef, localSpeechReadyRef, answerHandledRef, retryRef,
    recognitionRef, timeoutRef, soundResponseMsRef, questionStartRef, voiceMappingsRef,
    recordInvalidRef, recordPresentationRef, setSpeechSupported, setQuestionReady,
    setRecognitionFailed, setListenState, setHeard, setSpeechReport, setLocalSpeechStatus,
    setResult, handleResponse, stopListening,
}: RecognitionOptions) {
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
        const awaitingTiming = retryRef.current || soundResponseMsRef.current === null;
        // A partial "one" can still become "one oh eight". Only a completed
        // answer may show an incorrect result; matching interim answers stay responsive.
        setResult(!correct ? null : awaitingTiming
          ? { text: "Correct!", tone: "good" }
          : timedCorrectFeedback(latestResponseMs));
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
  }, [numberSpeechActiveRef, localSpeechReadyRef, answerHandledRef, retryRef,
    recognitionRef, timeoutRef, soundResponseMsRef, questionStartRef, voiceMappingsRef,
    recordInvalidRef, recordPresentationRef, setSpeechSupported, setQuestionReady,
    setRecognitionFailed, setListenState, setHeard, setSpeechReport, setLocalSpeechStatus,
    setResult, handleResponse, stopListening]);
  return startListening;
}
