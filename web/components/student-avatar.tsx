"use client";
import { useEffect, useMemo, useState } from "react";
import { GUMDROP_AVATARS, GumdropAvatar, avatarId } from "./gumdrop-avatar";
import { PracticeDialog } from "./practice-dialog";
import type { AutomaticProgress } from "../lib/automaticity";
import { rewardProgress, validateOutfit, type GumdropOutfit } from "../lib/learning-rewards";
import { DressedGumdrop } from "./dressed-gumdrop";

export function StudentAvatar({ studentId, name, editable = false, progress }: { studentId: string; name: string; editable?: boolean; progress?: AutomaticProgress | null }) {
  const [selected, setSelected] = useState("party");
  const [outfit, setOutfit] = useState<GumdropOutfit>({});
  const [open, setOpen] = useState(false);
  const key = `math-facts-avatar:${studentId}`;
  const outfitKey = `math-facts-outfit:${studentId}`;
  const rewards = useMemo(() => rewardProgress(progress?.learnerId === studentId ? progress : null), [progress, studentId]);
  const shownOutfit = progress ? validateOutfit(outfit, new Set(rewards.filter(r => r.unlocked).map(r => r.id))) : outfit;
  useEffect(() => {
    const read = () => { try { setSelected(avatarId(localStorage.getItem(key))); setOutfit(validateOutfit(JSON.parse(localStorage.getItem(outfitKey) ?? "{}"))); } catch { setSelected("party"); setOutfit({}); } };
    read(); window.addEventListener("math-facts-avatar", read); window.addEventListener("storage", read);
    return () => { window.removeEventListener("math-facts-avatar", read); window.removeEventListener("storage", read); };
  }, [key, outfitKey]);
  const saveOutfit = (next: GumdropOutfit) => {
    setOutfit(next);
    try { localStorage.setItem(outfitKey, JSON.stringify(next)); window.dispatchEvent(new Event("math-facts-avatar")); } catch { /* Retain the outfit for this visit. */ }
  };
  return <>
    {editable ? <button className="avatar-edit" onClick={() => setOpen(true)} aria-label={`Change ${name}'s avatar`}><DressedGumdrop id={selected} outfit={shownOutfit} className="gumdrop-small"/><span>My gumdrop · {rewards.filter(r => r.unlocked).length}/5 rewards</span></button> : <DressedGumdrop id={selected} outfit={shownOutfit} className="profile-gumdrop"/>}
    {open && <PracticeDialog title={`${name}’s gumdrop`} onClose={() => setOpen(false)}>
      <p>Pick your favorite. You can change it whenever you like.</p>
      <div className="gumdrop-preview"><DressedGumdrop id={selected} outfit={shownOutfit}/><span>Your look</span></div>
      <div className="avatar-picker" role="group" aria-label="Choose a gumdrop avatar">{GUMDROP_AVATARS.map(avatar => <button className="avatar-option" key={avatar.id} aria-pressed={selected === avatar.id} onClick={() => {
        setSelected(avatar.id); try { localStorage.setItem(key, avatar.id); window.dispatchEvent(new Event("math-facts-avatar")); } catch { /* Keep the choice for this visit. */ }
      }}><GumdropAvatar id={avatar.id}/><strong>{avatar.name}</strong><small>{selected === avatar.id ? "✓ Selected" : "Choose"}</small></button>)}</div>
      <h3>Your reward collection</h3><p className="muted">Practice unlocks new looks. Wrong answers never take rewards away. These are separate from your mastery scores.</p>
      <div className="reward-collection">{rewards.map(reward => <button key={reward.id} disabled={!reward.unlocked} aria-pressed={shownOutfit[reward.slot] === reward.id} className="reward-option" onClick={() => {
        const next = { ...shownOutfit }; if (next[reward.slot] === reward.id) delete next[reward.slot]; else next[reward.slot] = reward.id; saveOutfit(next);
      }}><span className="reward-icon" aria-hidden="true">{reward.icon}</span><strong>{reward.name}</strong><small>{reward.goal}</small><span>{reward.unlocked ? shownOutfit[reward.slot] === reward.id ? "✓ Wearing · remove" : "Unlocked · wear" : `${Math.min(reward.current, reward.target)} / ${reward.target} · Locked`}</span></button>)}</div>
      <p className="fine-print">Rewards follow your saved practice record. Your chosen face and outfit are saved on this browser.</p>
      <button className="button primary" onClick={() => setOpen(false)}>Done</button>
    </PracticeDialog>}
  </>;
}
