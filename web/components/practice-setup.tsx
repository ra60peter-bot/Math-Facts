import type { AutomaticProgress, getProgressSummary } from "../lib/automaticity";
import type { FactCard } from "../lib/cards";
import type { Operation } from "../lib/learning";
import { operationLabel, operationSymbol } from "../lib/practice-display";
import { WORST_FACT_OPTIONS } from "../lib/worst-facts";
import { FactGrid } from "./fact-grid";
import { LearningChallenge } from "./learning-challenge";

const QUESTION_COUNT_OPTIONS = [10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100];

type SetupProps = {
  name?: string;
  operation: Operation;
  setOperation: (op: Operation) => void;
  summary: ReturnType<typeof getProgressSummary> | null;
  progress: AutomaticProgress | null;
  questionCount: number;
  setQuestionCount: (n: number) => void;
  showProgress: () => void;
  selected: Set<string>;
  focus: number | null;
  setFocus: (count: number | null) => void;
  onChange: (facts: Set<string>) => void;
  historyLoaded: boolean;
  historyError: string;
  rankedCount: number;
  retryHistory: () => void;
  speechSupported: boolean;
  voiceStatus: "idle" | "loading" | "failed" | "ready";
  retryVoice: () => void;
  endSaved: () => void;
  start: () => void;
  challenge: (cards: FactCard[], challengeKey: string) => void;
};

export function PracticeSetup({ name, operation, setOperation, summary, progress, questionCount, setQuestionCount,
  showProgress, selected, focus, setFocus, onChange, historyLoaded, historyError, rankedCount, retryHistory,
  speechSupported, voiceStatus, retryVoice, endSaved, start, challenge }: SetupProps) {
  const session = progress?.session;
  const unfinished = session && session.status !== "ended" ? session : null;
  const subject = operationLabel(operation);
  const voiceBusy = voiceStatus === "loading";
  const noVoice = !speechSupported || voiceBusy;
  const ready = !noVoice && (unfinished || (selected.size > 0 && (focus === null || historyLoaded)));
  const count = unfinished?.factIds.length ?? selected.size;
  return <>
    <header className="home-greeting">
      <h1>{summary?.assessed ? "Welcome back" : "Let’s practice"}{name && `, ${name}`}!</h1>
      <p>Say each answer aloud. Aim to start speaking within 1.50 seconds.</p>
    </header>
    {!speechSupported && !voiceBusy && <p className="notice">This browser needs speech recognition to start a round. Try Chrome or Edge and allow microphone access.</p>}
    {voiceStatus === "failed" && <p className="notice">Number recognition couldn’t load. {speechSupported && "Browser recognition is available. "}
      <button className="text-button" onClick={retryVoice}>Try again</button></p>}
    <div className="operation-tabs" role="group" aria-label="Operation">
      {(["add", "sub", "mul"] as const).map(op => <button key={op} aria-pressed={operation === op}
        onClick={() => setOperation(op)}><span aria-hidden="true">{operationSymbol(op)}</span>{operationLabel(op)}</button>)}
    </div>
    {summary && <section className="subject-meter" aria-label={`${subject} mastery`}>
      <div className="meter-heading">
        <h2>{subject} mastery</h2>
        <strong>{summary.score.toLocaleString("en-US")}<small> / 1,000</small></strong>
      </div>
      <div className="meter-track" role="progressbar" aria-label={`${subject} mastery`}
        aria-valuemin={0} aria-valuemax={1000} aria-valuenow={summary.score}>
        <div style={{ width: `${summary.score / 10}%` }}/>
      </div>
      <div className="meter-caption">
        <span><b>{summary.verified} of {summary.total}</b> mastered<span> · {summary.assessed} tried</span></span>
        <button className="text-button" onClick={showProgress}>See my progress <span aria-hidden="true">→</span></button>
      </div>
    </section>}
    <div className="round-options">
      {unfinished ? <div className="saved-round">
        <div><strong>Finish your {operationLabel(unfinished.operation).toLowerCase()} round</strong>
          <p>{unfinished.gradedCount} of {unfinished.targetCount} answered. Resume with the same facts, or end it to choose a new set.</p>
        </div>
        <button className="text-button" onClick={endSaved}>End saved round</button>
      </div> : <>
        <label className="length-option">Questions
          <select value={questionCount} onChange={event => setQuestionCount(Number(event.target.value))}>
            {QUESTION_COUNT_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="focus-option">Focus on my toughest facts
          <select value={focus ?? "manual"} aria-describedby={focus === null ? undefined : "focus-help"}
            onChange={event => setFocus(event.target.value === "manual" ? null : Number(event.target.value))}>
            <option value="manual">My selected facts</option>
            {WORST_FACT_OPTIONS.map(n => <option value={n} key={n}>Toughest {n}</option>)}
          </select>
        </label>
      </>}
      {!unfinished && focus !== null && <div className="focus-help" id="focus-help" aria-live="polite">
        {!historyLoaded ? historyError ? <>{historyError} <button className="text-button" onClick={retryHistory}>Retry history</button></> :
          "Checking your past answers…" : focus === 5 ? <section className="toughest-five" aria-label="My toughest 5">
            <strong>My toughest 5</strong>
            {count > 0 ? <>
              <ul>{Array.from(selected, id => {
                const [, a, b] = id.split("-");
                return <li key={id}>{a} {operationSymbol(operation)} {b}</li>;
              })}</ul>
              <span>We update this list after every round. Facts you master drop out.</span>
              {count < 5 && <span> Only facts you’ve tried are included.</span>}
            </> : <span>{summary?.verified ? "You’ve mastered the facts on this list! Choose your own below to keep practicing." :
              "Choose a few facts below and play a round so we can find your toughest ones."}</span>}
          </section> : !rankedCount ? "Try a few facts first, or choose your own below." :
          <>Picked {count} {count === 1 ? "fact" : "facts"} from your history. Recent mistakes come first, then slower correct answers.
            {count < focus && " Only facts you’ve tried are included."}</>}
      </div>}
      <div className="start-dock">
        <button className="button primary start-round" onClick={start} disabled={!ready}>
          {voiceBusy ? "Preparing voice…" : unfinished ? "Resume round" : "Start practice"} <span aria-hidden="true">→</span>
        </button>
        <span>{count ? `${count} ${count === 1 ? "fact" : "facts"} selected` : "Choose at least one fact"}</span>
      </div>
      {!unfinished && <div className="round-extras">
        <LearningChallenge progress={progress} operation={operation} disabled={noVoice} onStart={challenge}/>
        <FactGrid operation={operation} selected={selected} onChange={onChange}/>
      </div>}
    </div>
  </>;
}
