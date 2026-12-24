import { agentReasonShort } from "./agentReasons.js";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { AgencLogo } from "./AgencLogo.js";
import { motionEnabled } from "../motion.js";
import { useChatMenuButton } from "../chatKeyboard.js";
import hermesLogo from "../../assets/agents/hermes.png";
import opencodeLogo from "../../assets/agents/opencode.png";
import piLogo from "../../assets/agents/pi.png";
import {
  agentLabel, isCustomAgentId, offeredAgents, OUTSIDE_AGENT_LABELS, RETIRED_AGENT_IDS,
  type BuiltinAgentId, type OutsideAgentId, type OutsideAgentsState, type OutsideAgentView,
} from "../../../shared/outsideAgents.js";
import { askAgentSignIn, useAgentSignIn } from "./AgentSignIn.js";

/**
 * The marks of open-source agents, from their own packages. Claude Code, Codex, Grok Build, Antigravity CLI and Gemini
 * CLI are shown by their text names with Desktop's own plain mark: Anthropic, OpenAI, Google and xAI allow their
 * names as plain text, and their logos only with written permission (product decision, 2026-11-26).
 */
export const AGENT_LOGOS: Readonly<Partial<Record<BuiltinAgentId, string>>> = {
  opencode: opencodeLogo, hermes: hermesLogo, pi: piLogo,
};
/** An agent's own logo when Desktop may draw it, else undefined (draw CustomAgentGlyph). */
export function agentLogo(agent: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(AGENT_LOGOS, agent) ? AGENT_LOGOS[agent as BuiltinAgentId] : undefined;
}
export { agentLabel };
const NOT_INSTALLED = "Not installed on this computer";

/** How a list draws one of the person's agents: whether it can be picked, its hover text, and why the wall cannot hold it. */
export function agentRow(agent: OutsideAgentView, active: ChatAgent, state: Pick<OutsideAgentsState, "unavailable">):
  { readonly blocked: boolean; readonly title?: string; readonly unavailable?: string } {
  // Only an installed agent says why the wall cannot hold it; a missing one says that it is missing.
  const unavailable = agent.installed ? agent.unavailable : undefined;
  const title = !agent.installed ? NOT_INSTALLED
    : unavailable ?? (agent.newerThanTested ? `${agent.version} · Tested through ${agent.newerThanTested}` : undefined);
  return {
    blocked: agent.id !== active && (!agent.installed || state.unavailable !== undefined || unavailable !== undefined),
    ...(title !== undefined ? { title } : {}),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

function CheckMark(): ReactNode {
  return (
    <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
      <path d="m3.2 7.4 2.6 2.6 5-5.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The switch's answer. An "on" answer is kept for the app run (the switch does not change while it runs). */
let agentsState: Promise<OutsideAgentsState> | null = null;
export function invalidateAgentList(): void {
  agentsState = null;
  window.dispatchEvent(new Event("outside-agents-changed"));
}
function outsideAgentsState(): Promise<OutsideAgentsState> {
  if (agentsState !== null) return agentsState;
  const asked = window.agenc.outsideAgents().catch(() => ({ enabled: false, agents: [] } as OutsideAgentsState));
  agentsState = asked;
  void asked.then(state => { if (!state.enabled && agentsState === asked) agentsState = null; });
  return asked;
}

/** Whether the outside agents switch is on, and which agents this computer has. Null until known. */
export function useOutsideAgents(wanted: boolean): OutsideAgentsState | null {
  const [state, setState] = useState<OutsideAgentsState | null>(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    const refresh = () => {
      void outsideAgentsState().then(next => { if (live) setState(next); });
    };
    refresh();
    window.addEventListener("outside-agents-changed", refresh);
    // The main process says when the login-shell read ended: the Hermes row may now differ (L11-1).
    const off = window.agenc.onOutsideAgentsChanged?.(() => invalidateAgentList());
    return () => { live = false; window.removeEventListener("outside-agents-changed", refresh); if (typeof off === "function") off(); };
  }, [wanted]);
  return wanted ? state : null;
}

export interface ExtraRecipients {
  readonly agents: readonly ChatAgent[];
  readonly toggle: (agent: ChatAgent) => void;
}

/** The most agents one message can go to. */
export const RECIPIENT_LIMIT = 3;

export type ChatAgent = "agenc" | OutsideAgentId;

/** What the picker needs from the app: the chat's agent, and how to change it. */
export interface AgentPickerProps {
  readonly recipients?: ExtraRecipients;
  /** The chat's folder; "" when there is no project (an agent picked then works in a private folder of its own). */
  readonly cwd: string;
  /** The agent of the chat on screen. */
  readonly active: ChatAgent;
  /** Whether the current chat has messages. */
  readonly hasMessages: boolean;
  /** Make `agent` the agent of the chat. Resolves with what to tell the person when it could not. */
  readonly onPick: (agent: ChatAgent) => Promise<string | AgentPickFailure | null>;
}

/** Why an agent could not be picked, said on the menu's line, with a way to fix it there when the app has one. */
export interface AgentPickFailure {
  readonly text: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

/** The menu's line for a pick that failed. Its action closes the menu and does what it says. */
export function AgentPickError({ failure, onDone }: { readonly failure: string | AgentPickFailure; readonly onDone: () => void }): ReactNode {
  const { text, action } = typeof failure === "string" ? { text: failure, action: undefined } : failure;
  return <div className="agent-menu-error" role="alert">
    {text}
    {action !== undefined && <button type="button" className="agent-menu-error-action" onClick={() => { onDone(); action.run(); }}>{action.label}</button>}
  </div>;
}

/** The mark of an ACP agent the person registered: it has no logo of its own, so a drawn agent prompt, never a letter. */
export function CustomAgentGlyph({ className }: { readonly className?: string }): ReactNode {
  return (
    <svg className={`agent-logo-custom${className !== undefined ? ` ${className}` : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.5 6.2 6.8 8l-2.3 1.8M8.3 10.2h3.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The small mark of an agent: AgenC's logo, an open-source CLI's own, or Desktop's plain glyph. */
export function AgentMark({ agent, large = false }: { readonly agent: ChatAgent; readonly large?: boolean }): ReactNode {
  return (
    <span className={`agent-logo${large ? " agent-logo-lg" : ""}`}>
      {agent === "agenc" ? <AgencLogo className="agent-logo-agenc" /> : agentLogo(agent) !== undefined ? <img src={agentLogo(agent)} alt="" /> : <CustomAgentGlyph />}
    </span>
  );
}

export function RecipientMarks({ agent, recipients }: { agent: ChatAgent; recipients?: ExtraRecipients | undefined }) {
  if (!recipients || recipients.agents.length === 1 && recipients.agents[0] === agent) return <AgentMark agent={agent} />;
  const agents = recipients.agents;
  return <span className="agent-recipient-marks" aria-label={agents.map(id => id === "agenc" ? "AgenC" : agentLabel(id)).join(", ")}>
    {agents.map(id => <AgentMark key={id} agent={id} />)}
  </span>;
}

/**
 * The agent of this chat: AgenC (the default), or the person's own Claude
 * Code or Codex. Picking one makes the main chat that agent's chat: the same
 * transcript and message box. The app handles continuing a conversation when the agent changes.
 */
export function AgentPicker({ active, onPick }: AgentPickerProps): ReactNode {
  const state = useOutsideAgents(true);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | AgentPickFailure | null>(null);
  const [starting, setStarting] = useState<ChatAgent | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const look = motionEnabled();
  const menu = useChatMenuButton(look, open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent): void => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  if (state === null || !state.enabled) return null;

  const done = () => {
    if (look) menu.triggerRef.current?.focus();
    setOpen(false);
  };
  const pick = async (agent: ChatAgent): Promise<void> => {
    if (agent === active) { done(); return; }
    setStarting(agent);
    setMessage(null);
    try {
      const failure = await onPick(agent);
      if (failure === null) done();
      else setMessage(failure);
    } finally { setStarting(null); }
  };

  const label = active === "agenc" ? "AgenC" : agentLabel(active);
  const row = (agent: ChatAgent, name: string, blocked: boolean, title?: string): ReactNode => (
    <button key={agent} type="button" role="menuitemradio" aria-checked={agent === active} title={title} tabIndex={look ? -1 : undefined}
      className={`agent-row${agent === active ? " is-active" : ""}`} disabled={blocked || starting !== null}
      onClick={() => void pick(agent)}>
      <AgentMark agent={agent} />
      <span className="agent-row-name">{starting === agent ? "Starting…" : name}</span>
      {agent === active && <span className="agent-row-check"><CheckMark /></span>}
    </button>
  );

  return (
    <div className="mep-wrap agent-picker" ref={wrap}>
      <button ref={menu.triggerRef} {...menu.triggerProps} type="button" className="mep-pill agent-pill" onClick={() => { setOpen(!open); setMessage(null); }}
        aria-haspopup="menu" aria-expanded={open} title="The agent of this chat">
        <AgentMark agent={active} />
        <span className="mep-pill-model">{label}</span>
      </button>
      {open && (
        <div className="agent-menu" role="menu" ref={menu.menuRef} {...menu.menuProps} aria-label={look ? "Chat agent" : undefined}>
          {row("agenc", "AgenC", false)}
          {offeredAgents(state.agents, active).map(agent => {
            const view = agentRow(agent, active, state);
            return row(agent.id, agent.label, view.blocked, view.title);
          })}
          {state.unavailable !== undefined && <div className="agent-menu-note" role="status">{state.unavailable}</div>}
          {message !== null && <AgentPickError failure={message} onDone={done} />}
        </div>
      )}
    </div>
  );
}

/**
 * The side list of the Agent row in the chat's one picker (the model pill's
 * menu): AgenC and the person's own agents, one per line, each with its own
 * mark. Picking one makes it the agent for the next message.
 */
/**
 * An Agent list row's name. An agent that cannot start here says why in the
 * row itself, under its name, not only on hover (rt17-a bug 6: Antigravity's
 * "needs a Gemini API key" was a tooltip only), and keeps its "unavailable" mark.
 */
export function AgentItemName({ name, unavailable }: { readonly name: string; readonly unavailable?: string | undefined }): ReactNode {
  if (unavailable === undefined) return <span className="mep-sub-title">{name}</span>;
  // One line under the name, cut with an ellipsis when longer; the whole reason on hover and for screen readers.
  return <>
    <span className="mep-sub-copy">
      <span className="mep-sub-title">{name}</span>
      <span className="mep-sub-note agent-unavailable-reason" title={unavailable}>
        <span aria-hidden="true">{agentReasonShort(unavailable)}</span>
        <span className="visually-hidden">{unavailable}</span>
      </span>
    </span>
    <span className="agent-sign-in-mark agent-unavailable-mark">unavailable</span>
  </>;
}

/** The include toggle in the chat look (product decision, 2026-11-18: no "include" word): + to add, minus to take out. */
function RecipientGlyph({ included }: { readonly included: boolean }): ReactNode {
  return <svg className="agent-recipient-glyph" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    {!included && <path d="M8 3.75v8.5" />}<path d="M3.75 8h8.5" />
  </svg>;
}

export function AgentList({ active, onPick, onDone, recipients, cwd }: {
  readonly active: ChatAgent;
  readonly onPick: AgentPickerProps["onPick"];
  readonly onDone: () => void;
  readonly recipients?: ExtraRecipients | undefined;
  /** The chat's folder: with the timeline switch on, a signed-out agent's row opens its login there. */
  readonly cwd?: string | undefined;
}): ReactNode {
  const state = useOutsideAgents(true);
  const [message, setMessage] = useState<string | AgentPickFailure | null>(null);
  const [starting, setStarting] = useState<ChatAgent | null>(null);
  // Sign-in markers: the timeline switch (motionEnabled reads it) and a folder for the login. Asked when the list opens.
  const signInShown = motionEnabled() && cwd !== undefined && cwd.length > 0;
  const signIn = useAgentSignIn(signInShown);
  useEffect(() => { if (signInShown) askAgentSignIn(); }, [signInShown]);
  if (state === null || !state.enabled) return null;
  const pick = async (agent: ChatAgent): Promise<void> => {
    if (agent === active) { onDone(); return; }
    setStarting(agent);
    setMessage(null);
    try {
      const failure = await onPick(agent);
      if (failure === null) onDone();
      else setMessage(failure);
    } finally { setStarting(null); }
  };
  // A signed-out agent's row opens its own login instead of making a chat whose first turn would fail.
  const openSignIn = async (agent: OutsideAgentId): Promise<void> => {
    setStarting(agent);
    setMessage(null);
    try {
      const result = await window.agenc.outsideAgentSignIn(agent, cwd ?? "");
      if (result.ok) onDone();
      else setMessage(result.message);
    } catch { setMessage("The login could not be opened."); }
    finally { setStarting(null); }
  };
  const selectedCount = recipients?.agents.length ?? 0;
  const atLimit = recipients !== undefined && selectedCount >= RECIPIENT_LIMIT;
  const item = (agent: ChatAgent, name: string, blocked: boolean, title?: string, unavailable?: string): ReactNode => {
    const selected = recipients?.agents.includes(agent) === true;
    const signedOut = signInShown && !blocked && agent !== "agenc" && signIn.signedOut.includes(agent);
    const button = signedOut ? <button key={agent} type="button" role="menuitem" aria-label={`${name}, sign in`}
      className="mep-sub-item agent-sub-item agent-signed-out" disabled={starting !== null} onClick={() => void openSignIn(agent)}>
      <AgentMark agent={agent} />
      <span className="mep-sub-title">{name}</span>
      <span className="agent-sign-in-mark">{starting === agent ? "opening" : "sign in"}</span>
      {agent === active && <span className="mep-sub-check"><CheckMark /></span>}
    </button> : <button key={agent} type="button" role="menuitemradio" aria-checked={agent === active} title={title}
      className="mep-sub-item agent-sub-item" disabled={blocked || starting !== null} onClick={() => void pick(agent)}>
      <AgentMark agent={agent} />
      <AgentItemName name={starting === agent ? "Starting…" : name} unavailable={unavailable} />
      {signInShown && !blocked && agent === "dsh" && signIn.signedIn?.includes(agent) &&
        <span className="agent-sign-in-mark">signed in</span>}
      {agent === active && <span className="mep-sub-check"><CheckMark /></span>}
    </button>;
    // A signed-out agent is not added to a message either; one already added can still be taken out.
    if (!recipients || blocked || (signedOut && !selected)) return button;
    return <div key={agent} className="agent-recipient-row">
      {button}
      {(agent !== active || recipients.agents.length > 1 || !selected) && <button type="button" className="agent-recipient-toggle" {...(motionEnabled() ? { role: "menuitemcheckbox", "aria-checked": selected } : { "aria-pressed": selected })}
        disabled={blocked || (!selected && recipients.agents.length >= RECIPIENT_LIMIT)}
        aria-label={`${selected ? "Remove" : "Include"} ${name}`} title={`${selected ? "Remove" : "Include"} ${name}`}
        onClick={() => recipients.toggle(agent)}>{motionEnabled() ? <RecipientGlyph included={selected} /> : selected ? "remove" : "include"}</button>}
    </div>;
  };
  return (
    <>
      {recipients !== undefined && <div className={`agent-recipient-status${atLimit ? " is-limit" : ""}`} role="status" aria-live="polite" aria-atomic="true">
        <div className="agent-recipient-status-head">
          <span className="agent-recipient-status-label">Recipients</span>{" "}
          <span className="agent-recipient-count">{selectedCount} of {RECIPIENT_LIMIT}</span>
        </div>{" "}
        {atLimit && <div className="agent-recipient-hint">Remove one to add another.</div>}
      </div>}
      {item("agenc", "AgenC", false)}
      {offeredAgents(state.agents, active).map(agent => {
        const view = agentRow(agent, active, state);
        return item(agent.id, agent.label, view.blocked, view.title, view.unavailable);
      })}
      {state.unavailable !== undefined && <div className="mep-sub-empty" role="status">{state.unavailable}</div>}
      {message !== null && <AgentPickError failure={message} onDone={onDone} />}
    </>
  );
}

/** How many lines the Agent row's side list has (AgenC and every agent it offers), to place it before it is drawn. */
export const AGENT_LIST_ROWS = 1 + Object.keys(OUTSIDE_AGENT_LABELS).length - RETIRED_AGENT_IDS.length;
