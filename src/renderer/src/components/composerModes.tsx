/**
 * Modes understood by the composer. Choosing a visible mode from the "+"
 * menu pins its icon beside the permission chip rather than typing words
 * into the input; the wording is only added when the message is sent.
 */

import type { ReactNode } from "react";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.35,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export interface ComposerMode {
  readonly key: string;
  readonly label: string;
  readonly hint: string;
  /** Prepended to the message when the mode is on at send time. */
  readonly prefix: string;
  /** Set on the session instead, for the modes core actually enforces. */
  readonly permissionMode?: "default" | "plan" | "acceptEdits" | "bypassPermissions";
  /**
   * Stays lit across sends. Plan is a stance for the conversation, not a
   * word added to one message: clearing it after the first prompt made the
   * icon vanish while the agent was still planning.
   */
  readonly sticky?: boolean;
  /**
   * Cannot share the input with the others. Goal does not colour the next
   * message, it sends the work somewhere else entirely, so a plan stance or
   * a swarm instruction lit beside it would promise something that never
   * reaches the run.
   */
  readonly exclusive?: boolean;
  readonly icon: ReactNode;
}

export const COMPOSER_MODES: readonly ComposerMode[] = [
  {
    key: "goal",
    label: "Goal",
    hint: "Implement it, prove it, have it reviewed",
    /*
     * A tag on the input, not a form. What you type is the goal, and
     * sending hands it to the daemon's verified-change workflow instead of
     * to the conversation. Anything the run still needs is asked afterwards,
     * the way a question from the agent is asked.
     */
    prefix: "",
    exclusive: true,
    icon: (
      <svg viewBox="0 0 16 16" width="16" height="16">
        <circle cx="8" cy="8" r="5.6" {...stroke} />
        <circle cx="8" cy="8" r="2.2" {...stroke} />
        <path d="M13.4 2.6 9.6 6.4" {...stroke} />
      </svg>
    ),
  },
  {
    key: "swarm",
    label: "Swarm",
    hint: "Split the work across agents",
    /*
     * Core's swarm is spawn_agent: named parallel teammates. Naming the
     * exact tool is what makes the model fan out instead of doing the
     * work alone — earlier wording pointed at TeamCreate, which daemon
     * sessions do not carry, and the model burned searches hunting it.
     */
    /*
     * Judgement, not a rule, for the same reason plan carries one: the mode
     * stays lit for the conversation, so a hard "always fan out" would turn
     * a one-line follow-up into three teammates and a merge.
     */
    prefix:
      "Swarm mode is on. If this splits into parts that can run at once, " +
      "spawn one named teammate per part with spawn_agent, making all calls " +
      "in parallel. Its required fields are exactly `message` and " +
      "`task_name`. Omit optional fields unless you are setting a non-empty " +
      "override, and do not invent fields that are not listed by the tool " +
      "schema. Then wait for the teammates and merge their results into one " +
      "answer. If it is one small thing, just do it.",
    /*
     * Stays lit across sends. The teammates keep working after the message
     * that spawned them, and clearing the mode on send took the icon out of
     * the input while the swarm was still visibly running. That is also why
     * the wording above ends with a judgement clause: a stance that is
     * re-sent every message would otherwise fan out a one-line follow-up.
     */
    sticky: true,
    icon: (
      <svg viewBox="0 0 16 16" width="16" height="16">
        <circle cx="8" cy="3.4" r="1.8" {...stroke} />
        <circle cx="3.6" cy="11.4" r="1.8" {...stroke} />
        <circle cx="12.4" cy="11.4" r="1.8" {...stroke} />
        <path d="M7 5 4.8 9.6M9 5l2.2 4.6M5.4 11.4h5.2" {...stroke} />
      </svg>
    ),
  },
  {
    key: "todo",
    label: "TODO",
    hint: "Track this message with a task list",
    prefix:
      "TODO mode: before starting work, use TodoWrite to create or update " +
      "the task list for this request. Keep that list current as work " +
      "progresses, marking work in progress and completing finished tasks:",
    icon: (
      <svg viewBox="0 0 16 16" width="16" height="16">
        <path
          d="m2.4 4.1 1.2 1.2 2-2.1M7.2 4.4h6.2M2.4 8 3.6 9.2l2-2.1M7.2 8.3h6.2M2.4 11.9l1.2 1.2 2-2.1M7.2 12.2h6.2"
          {...stroke}
        />
      </svg>
    ),
  },
  {
    key: "plan",
    label: "Plan mode",
    hint: "Explore, ask, then plan before touching anything",
    /*
     * Codex draws the same line: /plan is a collaboration mode, while
     * read-only is a separate permission setting. Core matches that with
     * the EnterPlanMode tool, which stashes the current mode, keeps the
     * agent read-only while it explores, and restores the mode when the
     * plan is approved through ExitPlanMode.
     *
     * So this asks the agent to enter plan mode and does NOT touch the
     * session's permission mode: flipping bypass to `plan` here turned a
     * session that never prompts into one that asks before every `ls`,
     * and left the user's bypass gone once the plan was done.
     */
    /*
     * Judgement, not a rule. The mode stays lit for the conversation, so a
     * hard "always plan" turned every follow-up tweak into an exploration
     * and an approval round. The agent decides per message whether the ask
     * is big enough to be worth planning.
     */
    prefix:
      "Plan mode is on. If this needs real work, use EnterPlanMode: explore " +
      "first, ask me anything you need with AskUserQuestion, then present " +
      "the plan and wait for my approval through ExitPlanMode before " +
      "changing anything. If it is a small or obvious change, just do it.",
    sticky: true,
    icon: (
      <svg viewBox="0 0 16 16" width="16" height="16">
        <path d="M8 1.8v1.2M2.6 8H1.4M14.6 8h-1.2M4.2 4.2l-.9-.9M11.8 4.2l.9-.9" {...stroke} />
        <path d="M8 4.6a3.4 3.4 0 0 1 2 6.1v1.1H6v-1.1A3.4 3.4 0 0 1 8 4.6ZM6.4 13.6h3.2" {...stroke} />
      </svg>
    ),
  },
];

/**
 * Modes the user can explicitly select from Add. TODO remains understood for
 * old/in-flight composer state and prefix cleanup, but task tracking itself is
 * an agent tool and does not belong in the user-facing menu.
 */
export const COMPOSER_ADD_MODES: readonly ComposerMode[] =
  COMPOSER_MODES.filter((mode) => mode.key !== "todo");

/** Modes core enforces on the session, as opposed to message wording. */
export function isEnforcedMode(key: string): boolean {
  return COMPOSER_MODES.some(
    (mode) => mode.key === key && mode.permissionMode !== undefined,
  );
}

/**
 * The wording a mode prepends is machinery, not something the user wrote:
 * the transcript shows their message, not the instruction that rode with
 * it. Kept in one place so display and sending cannot drift.
 */
export function stripModePrefixes(text: string): string {
  // Several modes can ride one message ("SWARM\nPLAN\ntext"), and a
  // single ordered pass left whichever prefix sat behind a newline — the
  // user's bubble and the session title then opened with the English
  // instruction block. Strip until nothing more comes off.
  let out = text.trimStart();
  let changed = true;
  while (changed) {
    changed = false;
    for (const mode of COMPOSER_MODES) {
      const prefix = mode.prefix.trim();
      if (prefix.length === 0) continue;
      if (out.startsWith(prefix)) {
        out = out.slice(prefix.length).trimStart();
        changed = true;
      }
    }
  }
  return out.trim();
}

/** Modes that outlive the message they were picked for. */
export function isStickyMode(key: string): boolean {
  return COMPOSER_MODES.some(
    (mode) => mode.key === key && (mode.sticky === true || mode.permissionMode !== undefined),
  );
}

/** State that survives a successful send, including the welcome handoff. */
export function composerModesAfterSend(
  active: readonly string[],
): readonly string[] {
  return active.filter((key) => isStickyMode(key));
}

/**
 * Modes shown in the composer can come from two authorities: the choices the
 * user armed in Add, and live state reported by the running agent. Runtime
 * modes are display-only — callers must keep using the armed list for
 * modePrefix(), otherwise an already-active Plan session would be told to
 * enter Plan again on every follow-up.
 */
export function displayedComposerModes(
  armed: readonly string[],
  runtime: readonly string[],
): readonly string[] {
  return [...armed, ...runtime.filter((key) => !armed.includes(key))];
}

/**
 * Once the runtime confirms a mode, it owns that mode's lifecycle. Remove
 * the matching local request so follow-up messages do not ask to enter the
 * mode again and an eventual runtime exit can make the indicator disappear.
 */
export function composerModesAfterRuntimeAuthority(
  armed: readonly string[],
  runtime: readonly string[],
): readonly string[] {
  const retained = armed.filter((key) => !runtime.includes(key));
  return retained.length === armed.length ? armed : retained;
}

/** Modes that refuse to share the input with any other. */
export function isExclusiveMode(key: string): boolean {
  return COMPOSER_MODES.some((mode) => mode.key === key && mode.exclusive === true);
}

/**
 * Toggle one mode while preserving the only exclusivity rule: Goal owns the
 * input by itself. Prefix modes otherwise compose in the order they were
 * picked; modePrefix gives their emitted wording a stable menu order.
 */
export function toggleComposerMode(
  active: readonly string[],
  key: string,
): readonly string[] {
  if (active.includes(key)) {
    return active.filter((entry) => entry !== key);
  }
  if (isExclusiveMode(key)) return [key];
  return [...active.filter((entry) => !isExclusiveMode(entry)), key];
}

/** The mode key a session permission corresponds to, if any. */
export function modeKeyForPermission(permission: string): string | null {
  return (
    COMPOSER_MODES.find((mode) => mode.permissionMode === permission)?.key ??
    null
  );
}

export const RECORDING_ICON: ReactNode = (
  <svg viewBox="0 0 16 16" width="16" height="16">
    <rect x="6" y="1.8" width="4" height="7.4" rx="2" {...stroke} />
    <path d="M3.6 7.4a4.4 4.4 0 0 0 8.8 0M8 11.8v2.4" {...stroke} />
  </svg>
);

/** The permission mode an active mode demands, if any. */
export function modePermission(
  active: readonly string[],
): ComposerMode["permissionMode"] {
  return COMPOSER_MODES.find(
    (mode) => active.includes(mode.key) && mode.permissionMode !== undefined,
  )?.permissionMode;
}

/** The wording the active modes add, in menu order, ahead of the message. */
export function modePrefix(active: readonly string[]): string {
  const lines = COMPOSER_MODES.filter(
    (mode) => active.includes(mode.key) && mode.prefix.length > 0,
  ).map((mode) => mode.prefix);
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** A pinned mode: its icon, and an X over it while the pointer is on it. */
export function ModeChip({
  mode,
  onRemove,
  locked = false,
}: {
  readonly mode: { readonly key: string; readonly label: string; readonly icon: ReactNode };
  readonly onRemove: () => void;
  /** Runtime owns this state; the chip reflects it instead of pretending to exit it. */
  readonly locked?: boolean;
}): ReactNode {
  return (
    <button
      className={`mode-chip${locked ? " locked" : ""}`}
      title={locked ? `${mode.label}: active in agent` : `${mode.label}: click to remove`}
      onClick={locked ? undefined : onRemove}
      aria-label={locked ? `${mode.label}, active in agent` : `${mode.label}, remove`}
    >
      <span className="mode-chip-icon">{mode.icon}</span>
      {!locked && (
        <span className="mode-chip-x" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14">
            <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" {...stroke} strokeWidth={1.6} />
          </svg>
        </span>
      )}
    </button>
  );
}
