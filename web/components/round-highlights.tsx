import type { AutomaticProgress } from "../lib/automaticity";
import { rewardProgress, roundHighlights } from "../lib/learning-rewards";

export function RoundHighlights({ progress, sessionId }: { progress: AutomaticProgress; sessionId: string }) {
  const gains = roundHighlights(progress, sessionId);
  const earned = rewardProgress(progress);
  const before = rewardProgress({ ...progress, events: progress.events.filter(e => e.sessionId !== sessionId) });
  // Mastery uses lifetime state; do not claim a new mastery reward without a baseline.
  const newRewards = earned.filter((r, i) => r.metric !== "mastered" && r.unlocked && !before[i].unlocked);
  const messages = [
    gains.remembered && { icon: "★", title: `${gains.remembered} remembered later`, text: "Different facts recalled quickly on valid spaced checks." },
    gains.recovered && { icon: "↗", title: `${gains.recovered} difficult facts answered`, text: "Your first answer was correct on facts you missed before this round." },
    gains.faster && { icon: "ϟ", title: `${gains.faster} facts became faster`, text: "Previously slower facts answered within 1.50s on your first try." },
    gains.explored && { icon: "✦", title: `${gains.explored} new facts explored`, text: "You gave these facts their first recorded practice." },
  ].filter(Boolean) as { icon: string; title: string; text: string }[];
  return <section className="round-highlights" aria-label="What changed this round"><h2>Your steps forward</h2>
    {messages.length ? <div className="round-gains">{messages.map(m => <article key={m.title}><span aria-hidden="true">{m.icon}</span><h3>{m.title}</h3><p>{m.text}</p></article>)}</div> : <p>{gains.attempts ? `You practiced ${gains.distinct} different ${gains.distinct === 1 ? "fact" : "facts"}. Some need more practice; this round helps us choose what to review next.` : "No scored answers this round. Your earlier progress is still here when you’re ready."}</p>}
    {newRewards.length > 0 && <p className="reward-earned" role="status">✦ Unlocked: {newRewards.map(r => r.name).join(", ")}. Open your gumdrop to try them on.</p>}
  </section>;
}
