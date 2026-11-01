import { GumdropAvatar } from "./gumdrop-avatar";
import type { GumdropOutfit } from "../lib/learning-rewards";

export function DressedGumdrop({ id, outfit, className = "" }: { id: string; outfit: GumdropOutfit; className?: string }) {
  return <span className={`dressed-gumdrop ${className}`} data-background={outfit.background} aria-hidden="true">
    <GumdropAvatar id={id}/>
    <svg className="gumdrop-outfit" viewBox="0 0 128 128" focusable="false">
      {outfit.hat && <g><path d="M36 28 60 0l27 28Z" fill="#8b5cf6" stroke="#f3e8ff" strokeWidth="2"/><path d="m61 9 2 5 6 1-4 4 1 5-5-3-5 3 1-5-4-4 6-1" fill="#ffdf70"/><path d="M28 28h64" stroke="#f3e8ff" strokeWidth="5" strokeLinecap="round"/></g>}
      {outfit.glasses && <g stroke="#d8b4fe" strokeWidth="4" fill="#492270"><rect x="18" y="44" width="40" height="25" rx="9"/><rect x="70" y="44" width="40" height="25" rx="9"/><path d="M58 53h12M9 49h9m92 0h9" fill="none"/></g>}
      {outfit.expression && <g><path d="M33 79q31 5 62 0c-1 39-60 39-62 0" fill="#492c21" stroke="#fcc21b" strokeWidth="5"/><path d="M37 82q27 4 54 0l-4 10H41Z" fill="#fff8e8"/><path d="M48 108q16-13 32 0" fill="#e97968"/></g>}
      {outfit.celebration && <g fill="#ff86cf"><path d="m9 23 3 7 8 3-8 3-3 8-3-8-6-3 6-3ZM116 75l3 7 8 3-8 3-3 8-3-8-7-3 7-3Z"/><circle cx="113" cy="17" r="4"/><circle cx="8" cy="106" r="4"/></g>}
    </svg>
  </span>;
}
