/**
 * The Agent list's sign-in (both switches on): which agents' own checks say
 * they are signed out, asked when the list opens (the main process keeps each
 * answer for a few minutes and runs nothing on a second ask), and which logins
 * opened from the list are open. While one is open, a quiet line over the
 * composer offers Back to chat.
 */
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { agentLabel, type OutsideAgentId, type OutsideSignInState } from "../../../shared/outsideAgents.js";

interface SignInView extends OutsideSignInState {
  /** Counts the main process's changes: an answer asked before one is dropped. */
  readonly revision: number;
}

const EMPTY: SignInView = { signedOut: [], signingIn: [], revision: 0 };
let view: SignInView = EMPTY;
const listeners = new Set<() => void>();
let unwatch: (() => void) | null = null;

function publish(next: SignInView): void {
  view = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // A login opened or ended, or an agent's login may have changed: the main process sends what it keeps now
  // (it checks nothing for that), and an answer asked before is dropped.
  if (unwatch === null) {
    const off = window.agenc.onOutsideSignInChanged?.(change => publish({
      signedOut: Array.isArray(change?.signedOut) ? change.signedOut : [],
      signingIn: Array.isArray(change?.signingIn) ? change.signingIn : [],
      revision: view.revision + 1,
    }));
    unwatch = typeof off === "function" ? off : () => {};
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { unwatch?.(); unwatch = null; }
  };
}

const ignore = (): (() => void) => () => {};

/** Asked when the Agent list opens. An answer that a change overtook is dropped. */
export function askAgentSignIn(): void {
  const asked = view.revision;
  void Promise.resolve(window.agenc.outsideAgentsSignIn?.()).then(answer => {
    if (view.revision !== asked || !Array.isArray(answer?.signedOut) || !Array.isArray(answer.signingIn)) return;
    publish({ signedOut: answer.signedOut, signingIn: answer.signingIn, revision: asked });
  }, () => undefined);
}

/** The list's answer, and the logins open from it. Nothing is asked or watched while `enabled` is false. */
export function useAgentSignIn(enabled: boolean): SignInView {
  const current = useSyncExternalStore(enabled ? subscribe : ignore, () => view);
  return enabled ? current : EMPTY;
}

/** Over the composer while an agent's login from the Agent list is open in the terminal. */
export function AgentSignInLine({ harness, welcome = false }: {
  readonly harness: OutsideAgentId;
  /** On the welcome screen: above the project band that floats over the composer, as its other notices. */
  readonly welcome?: boolean;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`session-notice pending agent-sign-in-line${welcome ? " welcome-notice" : ""}`} role="status">
      <span className="session-notice-text">Signing in to {agentLabel(harness)}</span>
      <button type="button" className="btn-secondary" disabled={busy}
        onClick={() => {
          setBusy(true);
          void window.agenc.outsideAgentSignInBack(harness).finally(() => {
            setBusy(false);
            document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
          });
        }}>
        Back to chat
      </button>
    </div>
  );
}
