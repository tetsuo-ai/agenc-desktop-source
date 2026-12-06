/**
 * Market waiting for something, said the way the chat says a turn is at work:
 * the app's ticker line, never a spinner (product decision, 2026-11-19: no spinners
 * anywhere). With the chat look on it leads with the AgenC mark, as the chat's
 * line does; with it off it is the chat's lowercase phrase alone, as on main.
 */
import type { ReactNode } from "react";
import { motionEnabled } from "../../motion.js";
import { AgencTraceMark } from "../timeline/AgencTraceMark.js";
import { TransientActivityLabel } from "../Transcript.js";

export function MarketTicker({ text, className }: { readonly text: string; readonly className?: string }): ReactNode {
  return (
    <span className={className === undefined ? "market-ticker" : `market-ticker ${className}`}>
      {motionEnabled() && <span className="ticker-mark" aria-hidden="true"><AgencTraceMark /></span>}
      <TransientActivityLabel text={text} />
    </span>
  );
}
