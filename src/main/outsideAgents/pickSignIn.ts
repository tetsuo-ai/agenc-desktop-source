/**
 * Sign in from the Agent list (timeline switch on). An agent whose own check
 * (signInState.ts) says it is signed out offers Sign in on its row, which
 * opens the same login a failed turn's Sign in opens: the installed CLI's own
 * login (signIn.ts), in a terminal tab, inside the same wall, with no chat and
 * no Market behind it. Back to chat ends the tab.
 *
 * When the tab ends, the agent is checked again the next time the list asks,
 * and its idle chats start their CLI again on their next message, so the CLI
 * reads what the login saved.
 */
import type { OutsideAgentId, OutsideChatActionResult, OutsideSignInState } from "../../shared/outsideAgents.js";
import { builtinLogin, type TerminalLogin } from "./signIn.js";
import { hasSignInCheck, type CheckedAgent, type SignInStates } from "./signInState.js";

/** Sent to the window when a login from the list opens or ends, or an agent's login may have changed. */
export const OUTSIDE_SIGN_IN_CHANGED_CHANNEL = "agenc:outsideSignInChanged";

interface OpenLogin {
  close: (() => void) | null;
  ended: boolean;
  readonly end: () => void;
}

export class PickSignIn {
  readonly #open = new Map<CheckedAgent, OpenLogin>();

  constructor(private readonly options: {
    readonly states: SignInStates;
    /** Opens the CLI's own login in a terminal tab of `windowId`. `onEnd` runs once, when the tab ends. */
    readonly open: (request: { readonly harness: CheckedAgent; readonly windowId: number; readonly cwd: string;
      readonly login: TerminalLogin; readonly onEnd: () => void }) => Promise<{ readonly close: () => void }>;
    /** After each change: what is kept (nothing is checked for it) and the logins open from the list. */
    readonly changed: (state: OutsideSignInState) => void;
    /** A login from the list ended. */
    readonly ended?: (harness: CheckedAgent) => void;
    readonly log?: (line: string) => void;
  }) {}

  get signingIn(): CheckedAgent[] { return [...this.#open.keys()]; }

  /** The list's answer: who is signed out (checked at most once every few minutes) and whose login is open. */
  async state(): Promise<OutsideSignInState> {
    return { signedOut: await this.options.states.signedOut(), signingIn: this.signingIn };
  }

  /** Opens the agent's own login, only for an agent the list marked. */
  async open(harness: unknown, windowId: number, cwd: string): Promise<OutsideChatActionResult> {
    // Antigravity has no sign-in check that makes no model call. Its own sign-in is offered from Settings > Market
    // after a refused login, so it opens without the "signed out" answer the other two wait for.
    const unchecked = harness === "antigravity";
    if (!unchecked && !hasSignInCheck(harness)) return { ok: false, message: "Sign-in unavailable." };
    if (this.#open.has(harness as CheckedAgent)) return { ok: true };
    if (!unchecked && await this.options.states.kept(harness as CheckedAgent) !== "signed-out") return { ok: false, message: "Sign-in unavailable." };
    const h = harness as CheckedAgent;
    if (this.#open.has(h)) return { ok: true };
    const login = builtinLogin(h);
    if (login === undefined) return { ok: false, message: "Sign-in unavailable." };
    const entry: OpenLogin = { close: null, ended: false, end: () => {
      if (entry.ended) return;
      entry.ended = true;
      if (this.#open.get(h) === entry) this.#open.delete(h);
      this.options.states.forget(h);
      try { this.options.ended?.(h); } catch (error) {
        this.options.log?.(`outside sign-in: after the login: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.#changed();
    } };
    this.#open.set(h, entry);
    try {
      entry.close = (await this.options.open({ harness: h, windowId, cwd, login, onEnd: entry.end })).close;
    } catch (error) {
      entry.ended = true;
      if (this.#open.get(h) === entry) this.#open.delete(h);
      return { ok: false, message: error instanceof Error ? error.message : "The login could not be opened." };
    }
    if (!entry.ended) this.#changed();
    return { ok: true };
  }

  /** Back to chat: ends the login's tab. */
  back(harness: unknown): OutsideChatActionResult {
    if (!hasSignInCheck(harness)) return { ok: false, message: "Sign-in unavailable." };
    const entry = this.#open.get(harness);
    if (entry === undefined) return { ok: true };
    try {
      if (entry.close === null) return { ok: false, message: "One moment, the login is still opening." };
      entry.close();
    } catch (error) {
      this.options.log?.(`outside sign-in: could not close the login: ${error instanceof Error ? error.message : String(error)}`);
      entry.end();
    }
    return { ok: true };
  }

  /** The agent's login may have changed elsewhere (a chat's own login ended, a turn said it is signed out). */
  forget(harness: OutsideAgentId): void {
    if (!hasSignInCheck(harness)) return;
    this.options.states.forget(harness);
    this.#changed();
  }

  #changed(): void {
    this.options.changed({ signedOut: this.options.states.keptSignedOut(), signingIn: this.signingIn });
  }
}
