/** What the renderer knows about outside agents (a person's own Claude Code or Codex). */

/**
 * The agents Desktop can drive in its main chat. Claude Code (stream-json)
 * and Codex (app-server) have engines of their own, Pi its RPC mode; the others speak ACP.
 */
export type BuiltinAgentId = "claude-code" | "codex" | "grok" | "antigravity" | "gemini" | "opencode" | "hermes" | "pi";

export type OutsideAgentId = BuiltinAgentId | `acp:${string}`;

export function isCustomAgentId(value: unknown): value is `acp:${string}` {
  return typeof value === "string" && /^acp:[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u.test(value) && value.trim() === value;
}

export function agentLabel(id: OutsideAgentId): string {
  return isCustomAgentId(id) ? id.slice(4) : OUTSIDE_AGENT_LABELS[id];
}

export const OUTSIDE_AGENT_IDS: readonly BuiltinAgentId[] = ["claude-code", "codex", "grok", "antigravity", "gemini", "opencode", "hermes", "pi"];

export const OUTSIDE_AGENT_LABELS: Readonly<Record<BuiltinAgentId, string>> = {
  "claude-code": "Claude Code", codex: "Codex", grok: "Grok Build", antigravity: "Antigravity CLI", gemini: "Gemini CLI",
  opencode: "OpenCode", hermes: "Hermes Agent", pi: "Pi",
};

export function isOutsideAgentId(value: unknown): value is OutsideAgentId {
  return typeof value === "string" && ((OUTSIDE_AGENT_IDS as readonly string[]).includes(value) || isCustomAgentId(value));
}

/**
 * Agents no list offers for anything new. A chat that already uses one still opens, sends and can move to
 * another agent. Gemini CLI: Google ended its sign-in for individuals (0.29.3, 2026-11-19: "This client is no
 * longer supported for Gemini Code Assist for individuals", with a pointer to Antigravity). Google's agent is
 * Antigravity CLI.
 */
export const RETIRED_AGENT_IDS: readonly BuiltinAgentId[] = ["gemini"];

export function isRetiredAgent(id: string): boolean {
  return (RETIRED_AGENT_IDS as readonly string[]).includes(id);
}


/**
 * The permission choices an outside chat offers in the chat look, in Desktop's words, each one a setting the agent's
 * CLI documents, which its engine applies (harnesses.ts names the options). Null: Desktop can change nothing there, so
 * no permission choice is drawn; an ACP agent's own session modes are then its control.
 *
 *   Claude Code: its --permission-mode, all four.
 *   Codex: its approval policy on each turn; it plans through its own preset in the "+", where a read-only Plan here
 *     would be a second one.
 *   Grok Build: Ask and Bypass as its documented session option `_meta.yoloMode` (false asks even where its own
 *     config says always-approve).
 *   Antigravity CLI: Ask, and Bypass through the approve-all option its ACP mode documents.
 *   Neither ACP mode documents an edits-only or plan setting.
 *   OpenCode: its own permission settings (edit, bash, webfetch) for this run through OPENCODE_PERMISSION (1.19.6) and
 *     OPENCODE_CONFIG_CONTENT (2.x): all ask,
 *     edits allowed and the rest asks, or all allowed (agentPermissions.ts). Its plan is its own Plan mode in the "+".
 *   Pi: Desktop's extension asks before every step but a read (Ask), before every step but a read or an edit (Edits),
 *     or is left out (Full access). Pi has no plan setting.
 *
 * Bypass is offered wherever the CLI has it (product decision, 2026-11-18 for Claude Code and Codex), and runs only inside
 * Desktop's own wall.
 */
const OUTSIDE_PERMISSION_CHOICES: Partial<Record<BuiltinAgentId, readonly import("./types.js").PermissionMode[]>> = {
  "claude-code": ["default", "plan", "acceptEdits", "bypassPermissions"],
  codex: ["default", "acceptEdits", "bypassPermissions"],
  grok: ["default", "bypassPermissions"],
  antigravity: ["default", "bypassPermissions"],
  opencode: ["default", "acceptEdits", "bypassPermissions"],
  pi: ["default", "acceptEdits", "bypassPermissions"],
};

/** An outside chat's permission choices, as above; null where Desktop can change nothing. */
export function outsidePermissionChoices(agent: OutsideAgentId): readonly import("./types.js").PermissionMode[] | null {
  return isCustomAgentId(agent) ? null : OUTSIDE_PERMISSION_CHOICES[agent] ?? null;
}

/** The agents a list offers: all but the retired ones, which only a chat already using one keeps. */
export function offeredAgents<T extends { readonly id: string }>(agents: readonly T[], active?: string): T[] {
  return agents.filter(agent => agent.id === active || !isRetiredAgent(agent.id));
}

export interface OutsideAgentView {
  readonly newerThanTested?: string;
  readonly id: OutsideAgentId;
  readonly label: string;
  readonly installed: boolean;
  readonly version: string | null;
  /** Why it cannot start a chat here, in words for the person (launcher.unavailable): its row says so and cannot be picked. */
  readonly unavailable?: string;
}

/**
 * Whether Desktop opens this agent's conversation in its own screen (a terminal tab). Hermes Agent's is not: a chat's
 * Hermes home and gateway are Desktop's (privateHermes.ts), and its own screen would run in the person's own.
 */
export function opensOwnScreen(id: OutsideAgentId): boolean {
  return !isCustomAgentId(id) && id !== "hermes";
}

export interface OutsideAgentsState {
  /** False unless the switch is on (AGENC_DESKTOP_OUTSIDE_AGENTS=1): then no picker is shown. */
  readonly enabled: boolean;
  /** Why this computer cannot start one, in words for the person. */
  readonly unavailable?: string;
  readonly agents: readonly OutsideAgentView[];
}

/** The Agent list's sign-in answer (timeline switch on). */
export interface OutsideSignInState {
  /** Agents whose own sign-in check says they are signed out: their row offers Sign in. */
  readonly signedOut: readonly OutsideAgentId[];
  /** Agents whose login, opened from the list, is open in a terminal tab. */
  readonly signingIn: readonly OutsideAgentId[];
}

export type OutsideAgentLaunchResult =
  | { readonly ok: true; readonly terminalId: string; readonly confinement: "bubblewrap" | "sandbox-exec" | "appcontainer" | "none" }
  | { readonly ok: false; readonly message: string };

/**
 * A chat whose agent is the person's own Claude Code or Codex. Its session id
 * starts with this prefix; Core's ids never do, and every request for such an
 * id is answered by Desktop's outside-agent host, never by the daemon.
 */
export const OUTSIDE_SESSION_PREFIX = "oa-";
export const OUTSIDE_AUTH_REQUIRED = "OUTSIDE_AUTH_REQUIRED";

export function isOutsideChatId(sessionId: string | null | undefined): boolean {
  return typeof sessionId === "string" && sessionId.startsWith(OUTSIDE_SESSION_PREFIX);
}

/** Which agent a chat belongs to, for the pill and the sidebar mark. */
export interface OutsideChatInfo {
  readonly sessionId: string;
  readonly harness: OutsideAgentId;
}

export type OutsideChatCreateResult =
  | { readonly ok: true; readonly session: import("./types.js").SessionInfo }
  | { readonly ok: false; readonly message: string };

/**
 * The model and effort the next turn of an outside chat uses. Null means the
 * CLI's own setting: Desktop passes nothing, so the person's own CLI config
 * decides. Desktop never writes that config.
 */
export interface OutsideModelChoice {
  readonly model: string | null;
  readonly effort: string | null;
  /**
   * The speed, one of the model's `speeds` ids. Absent or null: the CLI's own
   * setting. Codex takes it as `serviceTier` on turn/start; Claude Code's
   * "fast" is `fastMode` in the process's `--settings`.
   */
  readonly speed?: string | null;
}

/** One speed a model runs at, as the CLI offers it. */
export interface OutsideSpeedOption {
  /** What is passed to the CLI: Codex's service tier id ("default" is standard speed), Claude Code's "standard" or "fast". */
  readonly id: string;
  /** Lowercase, as the picker shows it ("standard", "fast"). */
  readonly label: string;
}

/** One model a CLI offers, as the CLI lists it (Codex) or documents it (Claude Code). */
export interface OutsideModelOption {
  /** What is passed to the CLI (`model` on Codex's turn/start, `--model` for Claude Code). */
  readonly id: string;
  /** The display name, lowercase and without dashes ("gpt 6.1 sol", "opus"). */
  readonly label: string;
  /** The efforts this model takes, in the CLI's own words. */
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  /** The CLI's own default model. */
  readonly isDefault?: boolean;
  /** The CLI's own words about this model, shown as the row's note (Claude Code's `description`). */
  readonly note?: string;
  /** The full model id an alias stands for now, as the CLI reported it ("opus" is "claude-opus-5-5"). */
  readonly resolvedModel?: string;
  /**
   * The speeds this model takes, standard first, only when the CLI says it
   * offers a choice (Codex's `serviceTiers`, Claude Code's `supportsFastMode`
   * with fast mode open to the account). Absent: no speed choice.
   */
  readonly speeds?: readonly OutsideSpeedOption[];
  /** The CLI's own default speed for this model, when it names one (Codex's `defaultServiceTier`). */
  readonly defaultSpeed?: string;
}

export interface OutsideModelCatalog {
  readonly harness: OutsideAgentId;
  /** ACP controls advertised by this session. Absent on older records and other routes. */
  readonly capabilities?: { readonly setModel: boolean; readonly setEffort: boolean };
  readonly models: readonly OutsideModelOption[];
  /**
   * "cli": the CLI listed them (Codex `model/list`, Claude Code's `initialize`
   * answer). "documented": the CLI gave no list, so these are the names its
   * help documents plus the one it reports.
   */
  readonly source: "cli" | "documented";
  /** Whether "the CLI's own setting" can be picked (Claude Code: no flag passed). */
  readonly offersDefault: boolean;
  /**
   * What "the CLI's own setting" means now, when the CLI said so (Claude Code's
   * "default" entry): the model it resolves to, its label and its efforts.
   */
  readonly defaultModel?: {
    readonly resolvedModel: string | null;
    readonly label: string;
    readonly efforts: readonly string[];
    readonly speeds?: readonly OutsideSpeedOption[];
  };
}

/** The option for a model id, matched on the id or on the full id an alias stands for. */
export function findOutsideModel(catalog: OutsideModelCatalog | null | undefined, id: string | null | undefined): OutsideModelOption | undefined {
  if (catalog == null || id == null) return undefined;
  return catalog.models.find(entry => entry.id === id) ?? catalog.models.find(entry => entry.resolvedModel === id);
}

export type OutsideModelCatalogResult =
  | { readonly ok: true; readonly catalog: OutsideModelCatalog }
  | { readonly ok: false; readonly message: string };

/**
 * One way of working an outside agent offers itself, in its own words: Claude
 * Code's plan permission mode, Codex's collaboration presets, an ACP agent's
 * session modes. Always read from the agent, never a mode Desktop made up.
 */
export interface OutsideAgentMode {
  /** The agent's own id for it ("plan", "build"). */
  readonly id: string;
  /** Its name as the agent gives it. */
  readonly label: string;
}

/** The modes an outside chat's agent offers, and the one its next message uses. */
export interface OutsideChatModes {
  readonly modes: readonly OutsideAgentMode[];
  /** The mode the next message uses; null: the agent's usual way of working. */
  readonly current: string | null;
  /**
   * True: each mode is a switch, and switching it off goes back to the agent's
   * usual way (Claude Code, Codex). False: the agent names no usual way, so one
   * of its modes is always on and leaving one means picking another (ACP).
   */
  readonly toggles: boolean;
  /**
   * Picked as the chat's permission mode, so the permission chip shows it too
   * (Claude Code's plan mode is one of its permission modes).
   */
  readonly asPermission?: true;
}

export type OutsideChatModesResult =
  | { readonly ok: true; readonly modes: OutsideChatModes }
  | { readonly ok: false; readonly message: string };

/** What an agent that offers no modes of its own answers. */
export const NO_OUTSIDE_MODES: OutsideChatModes = { modes: [], current: null, toggles: true };

/** A mode's name for a menu row: the agent's own words, on one short line, without long dashes. */
export function outsideModeLabel(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\s+/g, " ").trim().slice(0, 40);
}

/**
 * One of an outside agent's own commands for a chat, as the agent itself listed it: Claude Code's init line,
 * an ACP agent's `available_commands_update`, Pi's `get_commands`, or a Codex app-server method its own
 * command stands for. The person types `/name`, then what the hint asks for.
 */
export interface OutsideCommand {
  /** The name without its slash. */
  readonly name: string;
  /** The agent's own short description, on one line. */
  readonly description?: string;
  /** What follows the name, in the agent's words ("<name>", "[instructions]"). */
  readonly hint?: string;
}

/** A command name that types as one word after the slash. */
const COMMAND_NAME = /^[A-Za-z0-9_][A-Za-z0-9:._-]{0,127}$/;
const MAX_COMMANDS = 300;

/** An agent's words for one menu row: one line, no long dashes, bounded. */
export function outsideCommandText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s*[\u2013\u2014]\s*/g, ", ").replace(/\s+/g, " ").trim();
  if (text.length === 0) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The commands an agent listed, kept to names that type as one word, each once, bounded. */
export function outsideCommands(rows: readonly { readonly name: unknown; readonly description?: unknown; readonly hint?: unknown }[]): OutsideCommand[] {
  const seen = new Set<string>();
  const commands: OutsideCommand[] = [];
  for (const row of rows) {
    const name = typeof row.name === "string" ? row.name.replace(/^\//, "") : "";
    if (!COMMAND_NAME.test(name) || seen.has(name)) continue;
    seen.add(name);
    const description = outsideCommandText(row.description, 200);
    const hint = outsideCommandText(row.hint, 80);
    commands.push({ name, ...(description !== undefined ? { description } : {}), ...(hint !== undefined ? { hint } : {}) });
    if (commands.length >= MAX_COMMANDS) break;
  }
  return commands;
}

/** The listed command a message runs, when its text starts with `/name` of one; else null. */
export function listedCommand(commands: readonly OutsideCommand[] | undefined, text: string): OutsideCommand | null {
  const name = /^\/([^\s/]+)(?:\s|$)/.exec(text.trimStart())?.[1];
  return name === undefined ? null : commands?.find(command => command.name === name) ?? null;
}

/** Whether two lists say the same, so an unchanged report is not news. */
export function sameOutsideCommands(a: readonly OutsideCommand[] | undefined, b: readonly OutsideCommand[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((command, index) => command.name === b[index]!.name
    && command.description === b[index]!.description && command.hint === b[index]!.hint);
}

/** What the renderer shows about an outside chat, beyond its agent. Set only by the host. */
export interface OutsideChatState {
  /**
   * Changes whenever the agent lists other commands for this chat (timeline switch on); the list itself is asked for
   * the open chat only (`outsideChatCommands`). Absent: the agent has not said yet, so the composer lists nothing.
   */
  readonly commandsSeq?: number;
  readonly contextUsage?: import("./chatUsage.js").ChatContextUsage;
  readonly planWindows?: readonly import("./chatUsage.js").PlanWindow[];
  /** What the CLI reported for the chat's turns, summed by the chat host (timeline switch on). */
  readonly usage?: import("./chatUsage.js").OutsideChatUsage;
  /** The model the CLI last reported for this chat. Never filled in by Desktop. */
  readonly reportedModel: string | null;
  /** The effort the CLI last reported (Codex reports it; Claude Code does not). */
  readonly reportedEffort: string | null;
  /** The speed the CLI last reported, as a `speeds` id (Codex's thread service tier, Claude Code's fast mode state). */
  readonly reportedSpeed?: string | null;
  /**
   * Usage limit resets this account can use now, as the CLI counts them
   * (Codex's reset credits). Absent when there is none to use.
   */
  readonly limitResets?: number;
  /** The person's pick for this chat, kept in the chat store. */
  readonly pick: OutsideModelChoice | null;
  /** A pick made since the last turn started: it applies to the next message. */
  readonly pickPending: boolean;
  /** The CLI has a conversation for this chat (needed to open it in the CLI's own screen). */
  readonly hasConversation: boolean;
  /** The conversation is open in the CLI's own screen: the chat's composer waits. */
  readonly openInCli: boolean;
  readonly signingIn?: true;
  /** One short line about what happened in the CLI's own screen, until the next message. */
  readonly note?: string;
}

export type OutsideChatActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** What the CLI answered when a usage limit reset was used (Codex's `account/rateLimitResetCredit/consume`). */
export type OutsideLimitResetOutcome = "reset" | "nothingToReset" | "noCredit" | "alreadyRedeemed";

export type OutsideLimitResetResult =
  | { readonly ok: true; readonly outcome: OutsideLimitResetOutcome }
  | { readonly ok: false; readonly message: string };

const CLAUDE_FAMILY = /^(?:claude-)?(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[[^\]]+\])?$/i;

/**
 * A model id as the app shows model names: lowercase, no dashes.
 * "claude-opus-5-5" reads "opus 5.5", "gpt-6.1-sol" reads "gpt 6.1 sol".
 */
export function outsideModelLabel(id: string): string {
  const trimmed = id.trim();
  const claude = CLAUDE_FAMILY.exec(trimmed);
  if (claude !== null) {
    const version = claude[3] !== undefined ? `${claude[2]}.${claude[3]}` : claude[2];
    const suffix = claude[4] !== undefined ? ` ${claude[4].slice(1, -1)}` : "";
    return `${claude[1]!.toLowerCase()} ${version}${suffix}`.toLowerCase();
  }
  return trimmed.replace(/^claude-/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").toLowerCase();
}

/** The agents "Connect your agent" knows, in the order Market lists them. */
export const CONNECT_AGENT_IDS = ["claude-code", "codex", "grok", "antigravity", "gemini", "opencode", "pi", "hermes"] as const;
export type ConnectAgentId = (typeof CONNECT_AGENT_IDS)[number];

/**
 * "Connect your agent" in Market: the person's own coding agent (Claude Code,
 * Codex, Grok Build, Antigravity CLI, Gemini CLI, OpenCode, Pi or Hermes
 * Agent), in its own app, reaching Market through AgenC Desktop. Off unless
 * the switch is on.
 */
export interface MarketConnectionView {
  readonly id: ConnectAgentId;
  readonly label: string;
  readonly installed: boolean;
  /** Its version line, when it answered. */
  readonly version: string | null;
  /** Why it cannot use Market (no MCP, or too old), said plainly; null when it can. */
  readonly cannotConnect: string | null;
  readonly connected: boolean;
  /** When it last called a Market tool through Desktop (ms), or null. */
  readonly lastUsedAt: number | null;
  /** One sentence said before Connect runs: what changes on this computer. */
  readonly connectSentence: string;
  /** One sentence said before Disconnect runs. */
  readonly disconnectSentence: string;
  /** A plain line about where it uses Market, when that is limited; else null. */
  readonly note: string | null;
  /** After Desktop changed its settings file itself: the sentence for "Put it back", else null. */
  readonly undoSentence: string | null;
  /** Why it must be connected again (an earlier AgenC Desktop connected it with no key), else null. */
  readonly reconnectReason?: string | null;
}

export interface MarketConnectionsState {
  readonly enabled: boolean;
  readonly agents: readonly MarketConnectionView[];
}

export type MarketConnectResult =
  | { readonly ok: true; readonly state: MarketConnectionsState }
  | { readonly ok: false; readonly message: string };
