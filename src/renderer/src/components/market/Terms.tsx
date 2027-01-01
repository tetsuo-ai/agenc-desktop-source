/**
 * Our Terms stand above the button that connects an agent, hires, posts, offers, takes work or pays, until one of them
 * has been pressed on this computer. That press is the yes: no window of its own, no box to tick, and asked only once.
 */
import { useState, type ComponentProps } from "react";
import { TermsLink } from "../TermsLink.js";

const KEY = "agenc-desktop:terms";
/** The day of the Terms. When they change in something that needs a new yes, this changes with them. */
const TERMS = "2026-12-31";

export function termsAccepted(): boolean {
  try { return window.localStorage.getItem(KEY) === TERMS; } catch { return false; }
}
export function acceptTerms(): void {
  try { window.localStorage.setItem(KEY, TERMS); } catch { /* Then the line stands there once more. */ }
}

/** `by` names the press: "hiring", "posting". */
export function TermsLine({ by }: { readonly by: string }) {
  return <p className="market-terms">By {by} you agree to the <TermsLink /> and confirm that you are 18 or older.</p>;
}

/** The buttons under a decision. `by` names what the main one does; without it that button is no yes right now. */
export function DecisionButtons({ by, className = "market-actions", ...row }: { readonly by: string | undefined } & Omit<ComponentProps<"div">, "onClickCapture">) {
  // Read once, so that nothing moves under the pointer after the press.
  const [accepted] = useState(termsAccepted);
  const asks = !accepted && by !== undefined;
  return <>
    {asks && <TermsLine by={by} />}
    <div className={className} {...row} onClickCapture={event => {
      if (asks && (event.target as Element).closest(".market-button-primary")) acceptTerms();
    }} />
  </>;
}
