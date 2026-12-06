/**
 * The composer's "+" in an outside agent's chat (timeline switch on): only
 * what that agent can do, in its own words. Files and pictures when it takes
 * them now, then the modes it offers itself (Claude Code's plan permission
 * mode, Codex's collaboration presets, an ACP agent's session modes, unless
 * those are the composer's permission control). Never Core's Goal, Swarm or
 * plugins, which that agent would not see.
 */
import type { OutsideAgentMode, OutsideChatModes } from "../../../shared/outsideAgents.js";

export interface AgentAddMenu {
  /** The agent takes files and pictures now; null while it is asked. */
  readonly files: boolean | null;
  /** Its own modes; null while it is asked. */
  readonly modes: OutsideChatModes | null;
  /**
   * A set of its modes where one is always on is drawn as the composer's permission control (OutsideModeChoices),
   * so the "+" lists none of it: one place for them.
   */
  readonly setInComposer?: boolean;
  /** The menu opened: ask the agent again. */
  readonly onOpen: () => void;
  /** A mode picked by its id (null: the agent's usual way). */
  readonly onMode: (id: string | null) => void;
}

export interface AgentAddRow {
  readonly key: string;
  readonly label: string;
  /** The agent's mode id, for a mode row. */
  readonly mode?: string;
  readonly checked: boolean;
  /** Why it waits (a title only), when it cannot act yet. */
  readonly waiting?: string;
  /** "add": under the menu's Add heading. "mode": one of a set where one is always on. */
  readonly group: "add" | "mode";
}

/** The row the files entry gets while the agent is asked whether it takes pictures. */
export const AGENT_FILES_WAITING = "Checking picture support for this agent.";

/** The agent's modes the "+" lists: its switches, and a set where one is always on unless the composer draws it. */
function listedModes(agent: Pick<AgentAddMenu, "modes" | "setInComposer">): readonly OutsideAgentMode[] {
  const modes = agent.modes;
  if (modes === null) return [];
  return !modes.toggles && agent.setInComposer === true ? [] : modes.modes;
}

/** The rows of an outside agent's "+", in order. Empty: the agent offers nothing, so no "+" is drawn. */
export function agentAddRows(agent: Pick<AgentAddMenu, "files" | "modes" | "setInComposer">): readonly AgentAddRow[] {
  const rows: AgentAddRow[] = [];
  if (agent.files !== false) {
    rows.push({ key: "files", label: "Files and pictures", checked: false, group: "add",
      ...(agent.files === null ? { waiting: AGENT_FILES_WAITING } : {}) });
  }
  const modes = agent.modes;
  for (const mode of listedModes(agent)) {
    rows.push({ key: `mode:${mode.id}`, label: mode.label, mode: mode.id, checked: modes!.current === mode.id,
      group: modes!.toggles ? "add" : "mode" });
  }
  return rows;
}

/** Nothing to add and nothing left to ask: the "+" is not drawn. */
export function agentAddEmpty(agent: Pick<AgentAddMenu, "files" | "modes" | "setInComposer">): boolean {
  return agent.files === false && agent.modes !== null && listedModes(agent).length === 0;
}

/**
 * What picking a row asks for: a switch turns its mode on, or off back to the
 * agent's usual way; in a set where one is always on, the picked one (the one
 * already on stays). Undefined: nothing to change.
 */
export function agentModeAfterPick(modes: OutsideChatModes, id: string): string | null | undefined {
  const on = modes.current === id;
  if (modes.toggles) return on ? null : id;
  return on ? undefined : id;
}
