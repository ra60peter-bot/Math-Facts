"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { prepareVoice, startVoiceAttempt, unlockVoice, releaseVoiceAudio, type VoiceAttemptHandle } from "../lib/microphone-check";
import { confirmMicrophone, type VoiceMode } from "../lib/practice-preferences";

export function MicrophoneCheck({ engine = "numbers", preparing, troubleshooting = false, onContinue, onBack }: { engine?: VoiceMode; preparing?: boolean; troubleshooting?: boolean; onContinue?: () => void; onBack: () => void }) {
  const [state, setState] = useState("idle"), [heard, setHeard] = useState(""), [message, setMessage] = useState("");
  const attempt = useRef<VoiceAttemptHandle | null>(null), generation = useRef(0);
  const ownsAudio = useRef(false);
  const releaseCheckAudio = useCallback(() => {
    if (!ownsAudio.current) return;
    ownsAudio.current = false;
    releaseVoiceAudio();
  }, []);
  // Once this check has released capture, unmount must not close the session
  // that Start my round just opened in the same click's user activation.
  useEffect(() => () => { generation.current++; attempt.current?.cancel(); releaseCheckAudio(); }, [releaseCheckAudio]);
  async function check() {
    const version = ++generation.current;
    attempt.current?.cancel(); setState("loading"); setHeard(""); setMessage("");
    try {
      if (engine === "numbers") {
        ownsAudio.current = true;
        unlockVoice();
        await prepareVoice();
        if (version !== generation.current) return;
      }
      attempt.current = startVoiceAttempt({ engine, calibration: true,
        onReady: mark => { mark(); setState("listening"); },
        onTranscript: setHeard,
        onProcessing: () => setState("processing"),
        onAnswer: (_value, transcript) => {
          setHeard(transcript); setState("ready"); releaseCheckAudio();
          if (!confirmMicrophone()) setMessage("This check passed, but browser storage is unavailable. It can only be remembered for this visit.");
        },
        onFailure: text => { setMessage(text); setState("failed"); releaseCheckAudio(); },
      });
    } catch { if (version === generation.current) { setState("failed"); setMessage("Speech recognition could not start. Check your connection and try again."); releaseCheckAudio(); } }
  }
  const busy = ["loading", "listening", "processing"].includes(state);
  return <section className={`mic-check-panel${troubleshooting ? " mic-check-compact" : ""}`}>
    <button className="text-button" onClick={onBack}>← {troubleshooting ? "Back to controls" : "Back to my choices"}</button>
    <p className="eyebrow">{troubleshooting ? "Microphone troubleshooting" : "One-time sound check"}</p>
    {!troubleshooting && <div className={`mic-orb ${state === "ready" ? "ready" : ""}`} aria-hidden="true">{state === "ready" ? "✓" : "◉"}</div>}
    <h1>{state === "ready" ? "You’re ready to practice." : state === "listening" ? "Say a number, such as eight." : state === "loading" ? "Preparing your microphone…" : state === "processing" ? "Checking what we heard…" : "Let’s make sure we can hear you."}</h1>
    <p className="muted">{troubleshooting ? "Check this browser’s microphone without recording a practice result." : "One successful check is remembered for every student in this browser on this computer. An account owner can run it again from Family controls."}</p>
    <div aria-live="polite">{heard && <p>Heard: <strong>{heard}</strong></p>}{message && <p className="notice">{message}</p>}</div>
    {state === "ready" && !troubleshooting ? <button className="button primary" onClick={onContinue}>Start my round →</button> : <button className="button primary" disabled={busy || preparing} onClick={() => void check()}>{preparing ? "Preparing voice…" : busy ? "Listening…" : troubleshooting ? "Run microphone check" : "Try the microphone"}</button>}
    {!preparing && engine === "browser" && <p className="fine-print">This check and practice use browser recognition. Your browser may send audio to its speech service.</p>}
    <p className="fine-print">Allow microphone access if asked. Say one number in your usual voice. This check does not record a practice result.</p>
  </section>;
}
