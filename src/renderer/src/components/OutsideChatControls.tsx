/**
 * The composer controls of a chat whose agent is the person's own Claude Code
 * or Codex (AGENC_DESKTOP_OUTSIDE_AGENTS=1):
 *
 * - the model pill, in the look of the composer's model picker. It names the
 *   model the CLI reported, never one it did not, and offers the models and
 *   efforts the CLI itself gives (Codex's `model/list`, Claude Code's
 *   `initialize` answer; the names Claude Code's help documents when it gave
 *   none). Before a first message, a Claude Code chat shows what its own
 *   setting stands for, marked "default". A pick applies from the next
 *   message; a turn under way finishes on what it started with. With the
 *   switch on: a Speed row where the CLI lists speeds for the model, and a
 *   Usage row that only informs, opening a list only when the CLI offers
 *   this account something to do there (a usage limit reset).
 * - "Open in Claude Code" / "Open in Codex": the same conversation in the
 *   CLI's own full screen, in a terminal tab, for everything this chat does
 *   not cover.
 * - With the switch on, the permission control: Desktop's choices where the
 *   agent's CLI documents a setting for them, else the agent's own set of
 *   modes, else nothing at all.
 *
 * And the banner shown while the conversation is open there, with "Back to chat".
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import {
  findOutsideModel, opensOwnScreen, outsideModelLabel, outsidePermissionChoices, type OutsideAgentId, type OutsideChatModes, type OutsideChatState, type OutsideModelCatalog,
  type OutsideModelChoice,
} from "../../../shared/outsideAgents.js";
import type { PermissionMode } from "../../../shared/types.js";
import { createPortal } from "react-dom";
import { modelForNextMessage, modelsNewestFirst, speedInEffect } from "../outsidePickerModels.js";
import { timelineEnabled } from "../timeline.js";
import { effortColor } from "./EffortDial.js";
import { agentLabel, useOutsideAgents } from "./AgentPicker.js";
import type { ChatAgentRow } from "./ModelEffortPill.js";
import { leaveMenu, moveFocus, openMenuOnArrow } from "../chatKeyboard.js";
import { SideList, useSharedPickerWidth } from "./pickerSideList.js";
import { PermissionSelector } from "./PermissionSelector.js";
import { PERMISSION_LABELS, permissionOptionsFor } from "./SettingsView.js";

function ChevronDown(): ReactNode {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
      <path d="m3 4.6 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronRight(): ReactNode {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
      <path d="m4.6 3 3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckMark(): ReactNode {
  return (
    <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
      <path d="m3.2 7.4 2.6 2.6 5-5.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TerminalIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="m4.6 6.2 2 1.8-2 1.8M8.4 10h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Rows whose cost deserves a warning line, as in the composer's picker. */
const EXPENSIVE_EFFORTS = new Set(["xhigh", "max", "ultra"]);

type SubmenuKind = "agent" | "model" | "effort" | "speed" | "usage";

const percentage = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const resetTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** What the CLI said when a reset was used, in a few words (a used reset needs none: the row changes). */
const RESET_WORDS: Readonly<Record<string, string>> = {
  nothingToReset: "Nothing to reset", noCredit: "No reset left", alreadyRedeemed: "Already used",
};

/** A pick in the shape the host keeps: null when it is all the CLI's own setting; a speed only when one is picked. */
function choiceOf(model: string | null, effort: string | null, speed: string | null): OutsideModelChoice | null {
  return model === null && effort === null && speed === null ? null : { model, effort, ...(speed !== null ? { speed } : {}) };
}

export interface OutsideModelPillProps {
  readonly sessionId: string;
  readonly harness: OutsideAgentId;
  readonly state: OutsideChatState | undefined;
  /** A turn is under way: a pick waits for it to end. */
  readonly running: boolean;
  readonly disabled?: boolean;
  /** The chat's one picker: an Agent row above Model and Effort (see ModelEffortPill's `agent`). */
  readonly agent?: ChatAgentRow | undefined;
}

/** The model the next message uses, in words: the pick, or else what the CLI reported. */
function nextModel(state: OutsideChatState | undefined): string | null {
  return state?.pick?.model ?? state?.reportedModel ?? null;
}

export function OutsideModelPill({ sessionId, harness, state, running, disabled = false, agent }: OutsideModelPillProps): ReactNode {
  const parity = timelineEnabled();
  const [open, setOpen] = useState(false);
  // With the switch on, a list is placed by SideList from its row (`row`); `focus` when the keyboard opened it.
  const [submenu, setSubmenu] = useState<{ kind: SubmenuKind; top: number; right: number; row?: HTMLElement; focus?: boolean } | null>(null);
  const [catalog, setCatalog] = useState<OutsideModelCatalog | null>(null);
  const agents = useOutsideAgents(agent !== undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** Opened from the keyboard: focus the first row once the menu is drawn. */
  const focusFirstRow = useRef(false);
  const menuId = useId();
  const listId = `${menuId}-list`;
  useLayoutEffect(() => {
    if (!open || !focusFirstRow.current) return;
    focusFirstRow.current = false;
    menuRef.current?.querySelector<HTMLElement>(".mep-row-main")?.focus();
  }, [open]);
  useEffect(() => {
    if (!parity || disabled) return;
    const show = () => {
      focusFirstRow.current = true;
      setOpen(true);
      menuRef.current?.querySelector<HTMLElement>(".mep-row-main")?.focus();
    };
    window.addEventListener("agenc:open-chat-picker", show);
    return () => window.removeEventListener("agenc:open-chat-picker", show);
  }, [parity, disabled]);
  const [clock, setClock] = useState(Date.now);
  const windows = timelineEnabled() ? state?.planWindows?.filter(row => row.resetsAt === undefined || row.resetsAt > clock) ?? [] : [];
  const nextReset = Math.min(...windows.map(row => row.resetsAt ?? Infinity));
  useEffect(() => {
    if (!open || !Number.isFinite(nextReset)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(1, Math.min(2_147_483_647, nextReset - Date.now())));
    return () => window.clearTimeout(timer);
  }, [open, nextReset, clock]);

  // Read the CLI catalog before the first message so its default has a name.
  const unreported = (state?.reportedModel ?? null) === null;
  const needCatalog = !state?.openInCli && (open || (unreported && (parity || harness === "claude-code")));
  useEffect(() => {
    if (!needCatalog || catalog) return;
    let live = true;
    void window.agenc.outsideChatModels(sessionId).then(result => {
      if (!live) return;
      if (result.ok) setCatalog(result.catalog);
      else setLoadError(result.message);
    }, () => { if (live) setLoadError("Models unavailable"); });
    return () => { live = false; };
  }, [needCatalog, catalog, sessionId, open]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node) || root.current?.contains(target) === true) return;
      if (target instanceof Element && target.closest(".mep-submenu") !== null) return;
      setOpen(false); setSubmenu(null);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (!parity) { setOpen(false); setSubmenu(null); return; }
      if (event.defaultPrevented) return;
      const focused = document.activeElement;
      const inside = focused instanceof Element && (root.current?.contains(focused) === true || focused.closest(".mep-submenu") !== null);
      setOpen(false); setSubmenu(null);
      if (inside) triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onPointerDown); window.removeEventListener("keydown", onKey); };
  }, [open, catalog, sessionId]);

  const reported = state?.reportedModel ?? null;
  // Before a report: what the person's own setting stands for, when the CLI said so.
  const ownDefault = reported === null && (state?.pick?.model ?? null) === null ? catalog?.defaultModel ?? null : null;
  const pillModel = reported !== null ? outsideModelLabel(reported) : ownDefault?.label ?? "model";
  const pickedModel = state?.pickPending === true && (state.pick?.model ?? null) !== null;
  // Nothing reported yet and a model picked: the pill reads only "next <pick>".
  const showModel = reported !== null || ownDefault !== null || !pickedModel;
  const pending = state?.pickPending === true && state.pick !== null;
  // Codex reports its effort; Claude Code does not, so its pill shows the pick once a turn has used it.
  const shownEffort = state?.reportedEffort ?? (pending ? null : state?.pick?.effort ?? null);
  const pendingText = pending
    ? ["next", state?.pick?.model != null ? findOutsideModel(catalog, state.pick.model)?.label ?? outsideModelLabel(state.pick.model) : null,
      state?.pick?.effort ?? null].filter(Boolean).join(" ")
    : null;

  const nextName = modelForNextMessage(state, catalog) ?? agentLabel(harness);
  const selectedModel = nextModel(state);
  const option = findOutsideModel(catalog, selectedModel);
  const efforts = option?.efforts
    ?? ((state?.pick?.model ?? null) === null ? catalog?.defaultModel?.efforts : undefined)
    ?? catalog?.models[0]?.efforts ?? [];
  // A pending pick of another model shows that model's default effort; a pick that keeps the model keeps its effort.
  const selectedEffort = state?.pick?.effort ?? (parity && pending && (state?.pick?.model ?? null) !== null ? option?.defaultEffort : state?.reportedEffort) ?? null;
  // Speed, with the switch on: only the speeds the CLI lists for the model the next message uses.
  const speeds = !parity ? [] : option?.speeds
    ?? ((state?.pick?.model ?? null) === null && option === undefined ? catalog?.defaultModel?.speeds : undefined) ?? [];
  const standardSpeed = speeds[0]?.id ?? null;
  const selectedSpeed = speedInEffect(state, speeds, option?.defaultSpeed);
  const speedLabel = speeds.find(entry => entry.id === selectedSpeed)?.label ?? "standard";
  // Usage: the most limiting window is the row's value; a list opens only for a reset the CLI counts for this account.
  const limiting = windows.reduce<(typeof windows)[number] | undefined>((most, row) =>
    most === undefined || (row.usedPercent ?? -1) > (most.usedPercent ?? -1) ? row : most, undefined);
  const usageValue = limiting?.usedPercent !== undefined ? `${percentage.format(limiting.usedPercent)}% used` : limiting?.label ?? "";
  const usageTitle = limiting?.resetsAt === undefined ? undefined
    : windows.length > 1 ? `${limiting.label} resets ${resetTime.format(limiting.resetsAt)}` : `Resets ${resetTime.format(limiting.resetsAt)}`;
  const resets = parity && windows.length > 0 ? state?.limitResets ?? 0 : 0;
  useEffect(() => {
    if (submenu?.kind === "usage" && resets <= 0) setSubmenu(null);
  }, [submenu, resets]);
  // With the switch on, the trigger stretches to the open menu's width (and back as it closes).
  useSharedPickerWidth(parity, open, { wrap: root, menu: menuRef, trigger: triggerRef },
    [agent?.label, nextName, selectedEffort, selectedSpeed === standardSpeed ? "" : speedLabel].join("|"));

  const apply = async (choice: OutsideModelChoice | null): Promise<void> => {
    // With the switch on a pick leaves the picker open: the row and the check follow the chat's state.
    if (!parity) { setOpen(false); setSubmenu(null); }
    setMessage(null);
    try {
      const result = await window.agenc.outsideChatPick(sessionId, choice);
      if (!result.ok) setMessage(result.message);
    } catch { setMessage("Model choice could not be saved."); }
  };
  const pickModel = (model: string | null): void => {
    const target = model === null ? undefined : catalog?.models.find(entry => entry.id === model);
    const effort = state?.pick?.effort ?? null;
    // Keep the effort when the new model takes it.
    const keep = effort !== null && (target === undefined || target.efforts.includes(effort)) ? effort : null;
    // And the speed, when the new model lists it.
    const speed = state?.pick?.speed ?? null;
    const targetSpeeds = target?.speeds ?? (model === null ? catalog?.defaultModel?.speeds : undefined);
    void apply(choiceOf(model, keep, speed !== null && targetSpeeds?.some(entry => entry.id === speed) === true ? speed : null));
  };
  const pickEffort = (effort: string | null): void => {
    void apply(choiceOf(state?.pick?.model ?? null, effort, state?.pick?.speed ?? null));
  };
  const pickSpeed = (speed: string): void => {
    void apply(choiceOf(state?.pick?.model ?? null, state?.pick?.effort ?? null, speed));
  };
  const spendReset = async (): Promise<void> => {
    if (resetting) return;
    setResetting(true); setMessage(null);
    try {
      const result = await window.agenc.outsideChatResetLimit(sessionId);
      if (!result.ok) setMessage(result.message);
      else if (result.outcome === "reset") setSubmenu(null);
      else setMessage(RESET_WORDS[result.outcome] ?? null);
    } catch { setMessage("The reset could not be used."); }
    finally { setResetting(false); }
  };

  const anchor = (kind: SubmenuKind, row: HTMLElement, keyboard = false): void => {
    if (parity) {
      setSubmenu({ kind, top: 0, right: 0, row: row.closest<HTMLElement>(".mep-row") ?? row, focus: keyboard });
      return;
    }
    const rect = row.getBoundingClientRect();
    const rows = kind === "usage" ? windows.length : kind === "agent" ? (agents ? 1 + agents.agents.length : agent?.rows ?? 1) : kind === "model" ? (catalog?.models.length ?? 1) + 1 : efforts.length + 1;
    // Rows with a note are taller; the list is capped at 60vh (styles.css) and scrolls.
    const rowHeight = kind === "usage" ? 70 : !parity && kind === "model" && catalog?.models.some(model => model.note !== undefined) === true ? 44 : 38;
    const height = Math.min(16 + rows * rowHeight, window.innerHeight * 0.6);
    setSubmenu({ kind, top: parity ? Math.max(8, Math.min(rect.top - 8, (root.current?.getBoundingClientRect().top ?? window.innerHeight) - height - 10)) : Math.min(Math.max(8, rect.top - 8), Math.max(8, window.innerHeight - height - 8)),
      right: window.innerWidth - rect.left + 8 });
  };

  const label = agentLabel(harness);
  const close = (): void => { setOpen(false); setSubmenu(null); };
  /** With the switch on, an arrow on a row opens its list from the keyboard. */
  const rowProps = (kind: SubmenuKind) => parity ? {
    tabIndex: -1,
    "aria-haspopup": "menu" as const,
    "aria-expanded": submenu?.kind === kind,
    "aria-controls": submenu?.kind === kind ? listId : undefined,
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      anchor(kind, event.currentTarget, true);
    },
  } : {};

  /** The open side list's items: the same for both placements. */
  const subItems = submenu === null ? null : (
    <>
      {submenu.kind === "agent" && agent?.list(() => { if (parity) triggerRef.current?.focus(); close(); })}
      {submenu.kind === "usage" && resets > 0 && (
        <button type="button" role="menuitem" className="mep-sub-item outside-reset-usage" disabled={resetting}
          title={`${resets} ${resets === 1 ? "reset" : "resets"} available`} onClick={() => { void spendReset(); }}>
          <span className="mep-sub-copy"><span className="mep-sub-title">{resetting ? "resetting" : "reset usage"}</span></span>
        </button>
      )}
      {submenu.kind === "speed" && speeds.map(entry => (
        <SubItem key={entry.id} title={entry.label} checked={entry.id === selectedSpeed} onPick={() => pickSpeed(entry.id)} />
      ))}
      {(submenu.kind === "model" || submenu.kind === "effort") && catalog === null && <div className="mep-sub-empty" role="status">{loadError ?? "Asking the agent…"}</div>}
      {catalog !== null && submenu.kind === "model" && (
        <>
          {catalog.offersDefault && (
            <SubItem title={parity && catalog.defaultModel ? `default · ${catalog.defaultModel.label}` : "default"}
              note={catalog.defaultModel !== undefined ? `Your own setting, now ${catalog.defaultModel.label}` : "Your own setting"}
              checked={state?.pick?.model == null} onPick={() => pickModel(null)} />
          )}
          {(parity ? modelsNewestFirst(catalog) : catalog.models).map(entry => (
            <SubItem key={entry.id} title={entry.label}
              {...(entry.isDefault === true ? { note: "Its default" } : entry.note !== undefined ? { note: entry.note }
                : entry.id === reported ? { note: "Running now" } : {})}
              checked={entry.id === selectedModel && (state?.pick?.model != null || !catalog.offersDefault)}
              onPick={() => pickModel(entry.id)} />
          ))}
        </>
      )}
      {catalog !== null && submenu.kind === "effort" && (
        <>
          {catalog.offersDefault && (
            <SubItem title="default" note="Your own setting" checked={state?.pick?.effort == null && state?.reportedEffort == null}
              onPick={() => pickEffort(null)} />
          )}
          {efforts.length === 0 && <div className="mep-sub-empty" role="status">No effort levels for this model</div>}
          {efforts.map(effort => (
            <SubItem key={effort} title={effort}
              {...(EXPENSIVE_EFFORTS.has(effort) ? { note: "Consumes usage limits faster" } : option?.defaultEffort === effort ? { note: "Its default" } : {})}
              checked={effort === selectedEffort} onPick={() => pickEffort(effort)} />
          ))}
        </>
      )}
    </>
  );

  return (
    <div className={`mep-wrap outside-model${parity ? " conversation-picker" : ""}`} ref={root}
      onKeyDown={parity && open ? event => { leaveMenu(event, triggerRef.current, close); } : undefined}>
      <button ref={triggerRef} type="button" className={`mep-pill outside-model-pill${open ? " open" : ""}`} disabled={disabled}
        aria-haspopup="menu" aria-expanded={open}
        aria-controls={parity && open ? menuId : undefined}
        aria-label={parity ? [label, `Model ${nextName}`, selectedEffort ? `${selectedEffort} effort` : null, selectedSpeed !== standardSpeed ? speedLabel : null].filter(Boolean).join(", ") : undefined}
        onKeyDown={parity && !open ? openMenuOnArrow : undefined}
        title={parity ? (running ? `Next message: ${nextName}` : nextName) : reported !== null ? `${label} reports ${pillModel}`
          : ownDefault !== null ? `Your own ${label} setting, ${ownDefault.label} now`
            : `${label} has not said which model it runs yet`}
        onClick={event => {
          if (!open) {
            focusFirstRow.current = parity && event.detail === 0;
            setClock(Date.now());
            if (timelineEnabled() && (harness === "codex" || harness === "hermes" || harness === "antigravity") && catalog !== null) {
              void window.agenc.outsideChatModels(sessionId).catch(() => undefined);
            }
          }
          setOpen(!open); setSubmenu(null); setMessage(null);
        }}>
        {agent?.mark}
        {(parity || showModel) && <span className="mep-pill-model" key={parity ? nextName : pillModel}>{parity ? nextName : pillModel}</span>}
        {!parity && ownDefault !== null && <span className="outside-model-default">default</span>}
        {/* With the switch on, the chat's look sets the effort's grey in its stylesheet. */}
        {(parity ? selectedEffort : shownEffort) !== null && (
          <span className="mep-pill-effort outside-model-effort" style={parity ? undefined : { color: effortColor(shownEffort) }}>{parity ? selectedEffort : shownEffort}</span>
        )}
        {parity && selectedSpeed !== null && selectedSpeed !== standardSpeed && (
          <span className="mep-pill-effort mep-pill-speed outside-model-speed">{speedLabel}</span>
        )}
        {!parity && pendingText !== null && (
          <span className="outside-model-next" title="Your pick, used from the next message">{pendingText}</span>
        )}
        <span className="mep-pill-chevron"><ChevronDown /></span>
      </button>
      {message !== null && !open && <span className="outside-model-error" role="alert">{message}</span>}
      {open && (
        <div className="mep-menu outside-model-menu" role="menu" ref={menuRef} id={parity ? menuId : undefined} aria-label={parity ? "Chat settings" : undefined}
          {...(parity ? { onKeyDown: (event: ReactKeyboardEvent) => { moveFocus(event, menuRef.current, ".mep-row-main"); } } : {})}>
          {agent !== undefined && (
            <div className={`mep-row${submenu?.kind === "agent" ? " armed" : ""}`}
              onMouseEnter={event => anchor("agent", event.currentTarget)}>
              <button type="button" role="menuitem" className="mep-row-main" onClick={event => anchor("agent", event.currentTarget.parentElement!, parity && event.detail === 0)}
                {...rowProps("agent")}>
                <span className="mep-row-label">Agent</span>
                <span className="mep-row-value">{agent.label}</span>
                <span className="mep-row-chevron"><ChevronRight /></span>
              </button>
            </div>
          )}
          {catalog?.capabilities?.setModel !== false && <div className={`mep-row${submenu?.kind === "model" ? " armed" : ""}`}
            onMouseEnter={event => anchor("model", event.currentTarget)}>
            <button type="button" role="menuitem" className="mep-row-main" onClick={event => anchor("model", event.currentTarget.parentElement!, parity && event.detail === 0)}
                {...rowProps("model")}>
              <span className="mep-row-label">Model</span>
              <span className="mep-row-value">{parity ? nextName : selectedModel !== null ? option?.label ?? outsideModelLabel(selectedModel) : "default"}</span>
              <span className="mep-row-chevron"><ChevronRight /></span>
            </button>
          </div>}
          {catalog?.capabilities?.setEffort !== false && <div className={`mep-row${submenu?.kind === "effort" ? " armed" : ""}`}
            onMouseEnter={event => anchor("effort", event.currentTarget)}>
            <button type="button" role="menuitem" className="mep-row-main" onClick={event => anchor("effort", event.currentTarget.parentElement!, parity && event.detail === 0)}
                {...rowProps("effort")}>
              <span className="mep-row-label">Effort</span>
              <span className="mep-row-value">{selectedEffort ?? "default"}</span>
              <span className="mep-row-chevron"><ChevronRight /></span>
            </button>
          </div>}
          {speeds.length > 0 && <div className={`mep-row${submenu?.kind === "speed" ? " armed" : ""}`}
            onMouseEnter={event => anchor("speed", event.currentTarget)}>
            <button type="button" role="menuitem" className="mep-row-main" onClick={event => anchor("speed", event.currentTarget.parentElement!, parity && event.detail === 0)}
                {...rowProps("speed")}>
              <span className="mep-row-label">Speed</span>
              <span className="mep-row-value">{speedLabel}</span>
              <span className="mep-row-chevron"><ChevronRight /></span>
            </button>
          </div>}
          {/* No usage reading yet, no row: "unavailable" said nothing (product decision, 2026-11-18). */}
          {windows.length > 0 && (resets > 0
            ? <div className={`mep-row${submenu?.kind === "usage" ? " armed" : ""}`}
              onMouseEnter={event => anchor("usage", event.currentTarget)}>
              <button type="button" role="menuitem" className="mep-row-main" title={usageTitle}
                onClick={event => anchor("usage", event.currentTarget.parentElement!, parity && event.detail === 0)} {...rowProps("usage")}>
                <span className="mep-row-label">Usage</span>
                <span className="mep-row-value">{usageValue}</span>
                <span className="mep-row-chevron"><ChevronRight /></span>
              </button>
            </div>
            // Nothing to do there: the row only informs. No list, no chevron, not a stop for the arrow keys.
            : <div className="mep-row mep-row-info" role="menuitem" aria-disabled="true" title={usageTitle} onMouseEnter={() => setSubmenu(null)}>
              <span className="mep-row-label">Usage</span>
              <span className="mep-row-value">{usageValue}</span>
            </div>)}
        </div>
      )}
      {open && submenu !== null && (parity && submenu.row !== undefined ? (
        <SideList key={submenu.kind} id={listId} label={submenu.kind[0]!.toUpperCase() + submenu.kind.slice(1)} row={submenu.row} menu={menuRef.current} className="mep-submenu outside-model-submenu chat-picker-list"
          role="menu" focus={submenu.focus === true}
          onLeave={() => setSubmenu(null)}
          onBack={() => { const row = submenu.row; setSubmenu(null); row?.querySelector<HTMLElement>(".mep-row-main")?.focus(); }}>
          {subItems}
          {message !== null && <div className="mep-sub-empty" role="alert">{message}</div>}
        </SideList>
      ) : createPortal(
        <div className={`mep-submenu outside-model-submenu${parity ? " chat-picker-list" : ""}`} role="menu" style={{ top: submenu.top, right: submenu.right }}
          onMouseLeave={() => setSubmenu(null)}>
          {subItems}
        </div>, parity ? document.body : root.current!
      ))}
    </div>
  );
}

function SubItem({ title, note, checked, onPick }: {
  readonly title: string; readonly note?: string; readonly checked: boolean; readonly onPick: () => void;
}): ReactNode {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className="mep-sub-item" title={timelineEnabled() ? note : undefined} onClick={onPick}>
      <span className="mep-sub-copy">
        <span className="mep-sub-title">{title}</span>
        {!timelineEnabled() && note !== undefined && <span className="mep-sub-note">{note}</span>}
      </span>
      {checked && <span className="mep-sub-check"><CheckMark /></span>}
    </button>
  );
}

/** "Open in Claude Code": the same conversation in the CLI's own screen. */
export function OpenInCliButton({ sessionId, harness, state, running }: {
  readonly sessionId: string;
  readonly harness: OutsideAgentId;
  readonly state: OutsideChatState | undefined;
  readonly running: boolean;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { setMessage(null); }, [sessionId]);
  const label = agentLabel(harness);
  // A registered agent has no resume command; Hermes Agent's own screen would not be the chat's home (privateHermes.ts).
  if (!opensOwnScreen(harness)) return null;
  const ready = state?.hasConversation === true;
  const parity = timelineEnabled();
  if (parity && (!ready || running || state?.openInCli)) return null;
  const blocked = running || !ready || state?.openInCli === true || busy;
  const words = busy ? "Opening…" : `Open in ${label}`;
  const title = running ? `${label} is answering. Open it when the answer ends.`
    : !ready ? `Send a first message, then this conversation can open in ${label}.`
      : `Open this conversation in ${label}'s own screen, with its commands and settings`;
  return (
    <span className="outside-open-wrap">
      {/* With the switch on, the chat's look shows the icon alone; its words name it for the tooltip and screen readers. */}
      <button type="button" className="outside-open-cli" disabled={blocked} title={parity ? words : title}
        {...(parity ? { "aria-label": words } : {})}
        onClick={() => {
          setBusy(true); setMessage(null);
          void window.agenc.outsideChatOpenCli(sessionId).then(result => { if (!result.ok) setMessage(result.message); },
            () => setMessage(`${label} could not be opened.`)).finally(() => setBusy(false));
        }}>
        <TerminalIcon />
        {!parity && <span>{words}</span>}
      </button>
      {message !== null && <span className="outside-model-error" role="alert">{message}</span>}
    </span>
  );
}

/** What the app hands an outside chat's composer about its permissions (the chat look). */
export interface OutsidePermission {
  readonly harness: OutsideAgentId;
  /** The chat's permission mode as the chat host keeps it; absent: Ask. */
  readonly mode?: PermissionMode;
  readonly onPick: (mode: PermissionMode) => void;
  /** One of the agent's own modes was picked on its control, by its name: the app says so, as for its own choices. */
  readonly onAgentMode?: (label: string) => void;
}

/** The chat's notice line for one of an agent's own modes picked on its control, in the agent's name for it. */
export function agentModeNotice(label: string): string {
  return `Mode: ${label}.`;
}

/**
 * An outside chat's permission choices, in Desktop's words, each one a setting the agent's CLI documents
 * (`outsidePermissionChoices`): all four for Claude Code, Codex without Plan (its own preset in the "+" plans), Ask
 * and Bypass for Grok Build and Antigravity CLI. Nothing for an agent where Desktop can change nothing: a choice that
 * could not work is not shown, and neither is a label about it.
 */
export function OutsidePermissionChoices({ harness, mode, onPick }: OutsidePermission): ReactNode {
  const choices = outsidePermissionChoices(harness);
  if (choices === null) return null;
  const value = mode ?? "default";
  return (
    <PermissionSelector label={PERMISSION_LABELS[value] ?? "Ask"} value={value}
      options={permissionOptionsFor().filter(option => choices.includes(option.value))}
      onPick={picked => onPick(picked as PermissionMode)} />
  );
}

/**
 * An agent's own set of modes, one always on (an ACP agent's session modes: Hermes Agent's Default, Accept Edits and
 * Don't Ask, OpenCode's Build and Plan), as its chat's control where Desktop has no permission choice of its own: the
 * one in use on it, the others to pick, in the agent's words. A pick goes to the agent through its own mechanism
 * before the chat's next message. Nothing while the agent has not said, or offers no such set.
 */
export function OutsideModeChoices({ modes, onPick }: {
  readonly modes: OutsideChatModes | null;
  /** The picked mode's id and its name. */
  readonly onPick: (id: string, label: string) => void;
}): ReactNode {
  if (modes === null || modes.toggles || modes.modes.length === 0) return null;
  const current = modes.modes.find(mode => mode.id === modes.current);
  return (
    <PermissionSelector name="Mode" label={current?.label ?? "Mode"} value={current?.id ?? ""}
      options={modes.modes.map(mode => ({ value: mode.id, label: mode.label }))}
      onPick={id => { if (id !== current?.id) onPick(id, modes.modes.find(mode => mode.id === id)?.label ?? id); }} />
  );
}

/** What an outside chat says while its conversation is open in the CLI's own screen (banner and composer). */
export function outsideCliOpenText(harness: OutsideAgentId): string {
  return `Open in ${agentLabel(harness)}'s own screen, in the terminal.`;
}

/** Shown above the composer while the conversation is open in the CLI's own screen. */
export function OutsideCliBanner({ sessionId, harness }: { readonly sessionId: string; readonly harness: OutsideAgentId }): ReactNode {
  const [busy, setBusy] = useState(false);
  const label = agentLabel(harness);
  return (
    <div className="session-notice info outside-cli-banner" role="status">
      <span className="session-notice-text">{outsideCliOpenText(harness)} The chat waits until you come back.</span>
      <button type="button" className="btn-secondary" disabled={busy}
        onClick={() => { setBusy(true); void window.agenc.outsideChatBack(sessionId).finally(() => setBusy(false)); }}>
        {busy ? "Going back…" : "Back to chat"}
      </button>
    </div>
  );
}
