/**
 * Command palette. Type to filter chats, models, and actions. Arrows move
 * through one list, Enter runs the highlighted row, Esc closes.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBrowserSuspension } from "../useBrowserSuspension.js";

import type { SessionInfo } from "../../../shared/types.js";
import { sessionLabel } from "../store.js";
import { displayTitle, isLeakedPrefixTitle } from "../sessionMeta.js";
import type { SessionMetaMap } from "../sessionMeta.js";
import { resolveDark } from "../settings.js";

const CHAT_LIMIT = 8;
const MODEL_LIMIT = 8;

export const BUG_REPORT_URL =
  "https://github.com/tetsuo-ai/agenc-desktop-source/issues/new?template=bug_report.yml";

export type PaletteModel = { readonly id: string; readonly label: string };

export type PaletteCommands = {
  readonly newChat: () => void;
  /** Accelerator from Settings > Shortcuts, such as CommandOrControl+N. */
  readonly newChatShortcut: string;
  readonly openMarket: () => void;
  readonly openMarketJobs: () => void;
  readonly postRequest: () => void;
  readonly openSettings: () => void;
  readonly openShortcuts: () => void;
  readonly openPlugins: () => void;
  readonly appTheme: "system" | "light" | "dark";
  readonly setAppTheme: (theme: "light" | "dark") => void;
};

export type PaletteKind = "chat" | "archived chat" | "model" | "action";
export type PaletteGroup = "Chats" | "Models" | "Actions";

export type PaletteAction = {
  readonly id: string;
  readonly name: string;
  readonly keywords: string;
  readonly shortcut: string;
  readonly ariaKeyshortcuts: string;
  readonly run: () => void;
};

export type PaletteRow = {
  readonly id: string;
  readonly name: string;
  readonly kind: PaletteKind;
  readonly group: PaletteGroup;
  readonly detail: string;
  readonly shortcut: string;
  readonly ariaKeyshortcuts: string;
  readonly run: () => void;
};

export type PaletteKey =
  | { readonly type: "move"; readonly highlight: number }
  | { readonly type: "activate" }
  | { readonly type: "close" }
  | { readonly type: "none" };

/** "CommandOrControl+N" is shown as "Ctrl/Cmd N". */
export function shortcutLabel(accel: string): string {
  return accel
    .split("+")
    .filter((part) => part.length > 0)
    .map((part) => (part === "CommandOrControl" ? "Ctrl/Cmd" : part))
    .join(" ");
}

/** aria-keyshortcuts spells CommandOrControl as both Control and Meta. */
export function shortcutAria(accel: string): string {
  const parts = accel.split("+").filter((part) => part.length > 0);
  const at = parts.indexOf("CommandOrControl");
  if (at < 0) return parts.join("+");
  const chord = (name: string): string => parts.map((part, index) => (index === at ? name : part)).join("+");
  return `${chord("Control")} ${chord("Meta")}`;
}

export function paletteRowLabel(name: string, kind: PaletteKind): string {
  return `${name}, ${kind}`;
}

/** The other appearance: system follows the opposite of what is on screen now. */
export function toggledAppTheme(theme: PaletteCommands["appTheme"]): "light" | "dark" {
  if (theme === "light") return "dark";
  if (theme === "dark") return "light";
  return resolveDark("system") ? "light" : "dark";
}

export function reportProblem(): void {
  void window.agenc.openExternal(BUG_REPORT_URL);
}

/** Used when a caller has not wired the palette into the app shell yet. */
const IDLE_COMMANDS: PaletteCommands = {
  newChat: () => {},
  newChatShortcut: "CommandOrControl+N",
  openMarket: () => {},
  openMarketJobs: () => {},
  postRequest: () => {},
  openSettings: () => {},
  openShortcuts: () => {},
  openPlugins: () => {},
  appTheme: "dark",
  setAppTheme: () => {},
};

export function paletteActions(commands: PaletteCommands): readonly PaletteAction[] {
  const shortcut = commands.newChatShortcut.trim();
  const shown = shortcut.length > 0 ? shortcutLabel(shortcut) : "";
  const aria = shortcut.length > 0 ? shortcutAria(shortcut) : "";
  return [
    {
      id: "new-chat",
      name: "New chat",
      keywords: "new session conversation start",
      shortcut: shown,
      ariaKeyshortcuts: aria,
      run: commands.newChat,
    },
    {
      id: "open-market",
      name: "Open Market",
      keywords: "marketplace hire wallet",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.openMarket,
    },
    {
      id: "open-market-jobs",
      name: "Open Market jobs",
      keywords: "jobs working buying tasks underway",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.openMarketJobs,
    },
    {
      id: "post-request",
      name: "Post a request",
      keywords: "hire post job request form offer marketplace",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.postRequest,
    },
    {
      id: "open-settings",
      name: "Open Settings",
      keywords: "preferences options",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.openSettings,
    },
    {
      id: "open-shortcuts",
      name: "Open Shortcuts",
      keywords: "keyboard hotkeys keys settings",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.openShortcuts,
    },
    {
      id: "open-plugins",
      name: "Open Plugins",
      keywords: "extensions skills addons",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: commands.openPlugins,
    },
    {
      id: "switch-theme",
      name: "Switch light and dark",
      keywords: "theme appearance mode light dark",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: () => commands.setAppTheme(toggledAppTheme(commands.appTheme)),
    },
    {
      id: "report-problem",
      name: "Report a problem",
      keywords: "bug issue feedback help",
      shortcut: "",
      ariaKeyshortcuts: "",
      run: reportProblem,
    },
  ];
}

function sessionName(session: SessionInfo, sessionMeta: SessionMetaMap): string {
  const title = sessionMeta[session.sessionId]?.title;
  return title !== undefined && !isLeakedPrefixTitle(title)
    ? displayTitle(title)
    : sessionLabel(session);
}

function folderLeaf(cwd: string | undefined): string {
  return (cwd ?? "").split("/").filter(Boolean).pop() ?? "";
}

function actionMatches(action: PaletteAction, needle: string): boolean {
  if (needle.length === 0) return true;
  return `${action.name} ${action.keywords}`.toLowerCase().includes(needle);
}

/**
 * Empty query: recent chats, then actions. A query: chats, then models,
 * then actions. Chats keep the old order (active before archived, eight at most).
 */
export function buildPaletteRows(input: {
  readonly query: string;
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly models?: readonly PaletteModel[];
  readonly actions: readonly PaletteAction[];
  readonly onPick: (session: SessionInfo) => void;
  readonly onPickModel?: (id: string) => void;
}): PaletteRow[] {
  const needle = input.query.trim().toLowerCase();
  const matches = (session: SessionInfo): boolean =>
    needle.length === 0 ||
    sessionName(session, input.sessionMeta).toLowerCase().includes(needle) ||
    (session.cwd ?? "").toLowerCase().includes(needle);
  const active: SessionInfo[] = [];
  const archived: SessionInfo[] = [];
  for (const session of input.sessions) {
    if (!matches(session)) continue;
    (input.sessionMeta[session.sessionId]?.archived === true ? archived : active).push(session);
  }
  const chats = [...active, ...archived].slice(0, CHAT_LIMIT);
  const models = needle.length === 0
    ? []
    : (input.models ?? [])
      .filter((model) => model.id.toLowerCase().includes(needle) || model.label.toLowerCase().includes(needle))
      .slice(0, MODEL_LIMIT);
  const chatRows: PaletteRow[] = chats.map((session) => {
    const archivedRow = input.sessionMeta[session.sessionId]?.archived === true;
    return {
      id: session.sessionId,
      name: sessionName(session, input.sessionMeta),
      kind: archivedRow ? "archived chat" : "chat",
      group: "Chats",
      detail: folderLeaf(session.cwd),
      shortcut: "",
      ariaKeyshortcuts: "",
      run: () => input.onPick(session),
    };
  });
  const modelRows: PaletteRow[] = models.map((model) => ({
    id: model.id,
    name: model.label,
    kind: "model",
    group: "Models",
    detail: "model",
    shortcut: "",
    ariaKeyshortcuts: "",
    run: () => input.onPickModel?.(model.id),
  }));
  const actionRows: PaletteRow[] = input.actions.filter((action) => actionMatches(action, needle)).map((action) => ({
    id: action.id,
    name: action.name,
    kind: "action",
    group: "Actions",
    detail: "",
    shortcut: action.shortcut,
    ariaKeyshortcuts: action.ariaKeyshortcuts,
    run: action.run,
  }));
  return [...chatRows, ...modelRows, ...actionRows];
}

/** Arrows, Enter, and Esc across the one list. Other keys are left for the field. */
export function applyPaletteKey(key: string, highlight: number, count: number): PaletteKey {
  if (key === "ArrowDown" || key === "ArrowUp") {
    if (count <= 0) return { type: "move", highlight: 0 };
    const next = key === "ArrowDown"
      ? Math.min(highlight + 1, count - 1)
      : Math.max(highlight - 1, 0);
    return { type: "move", highlight: next };
  }
  if (key === "Enter") return count > 0 ? { type: "activate" } : { type: "none" };
  if (key === "Escape") return { type: "close" };
  return { type: "none" };
}

export function SearchPalette({
  models, onPickModel,
  sessions,
  sessionMeta,
  commands = IDLE_COMMANDS,
  onPick,
  onClose,
}: {
  readonly models?: readonly PaletteModel[];
  readonly onPickModel?: (id: string) => void;
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly commands?: PaletteCommands;
  readonly onPick: (session: SessionInfo) => void;
  readonly onClose: () => void;
}): ReactNode {
  useBrowserSuspension(true);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [seenQuery, setSeenQuery] = useState(query);
  if (query !== seenQuery) {
    setSeenQuery(query);
    setHighlight(0);
  }

  const actions = useMemo(
    () => paletteActions(commands),
    [commands],
  );
  const rows = useMemo(
    () => buildPaletteRows({
      query,
      sessions,
      sessionMeta,
      ...(models !== undefined ? { models } : {}),
      actions,
      onPick,
      ...(onPickModel !== undefined ? { onPickModel } : {}),
    }),
    [query, sessions, sessionMeta, models, actions, onPick, onPickModel],
  );
  const bounded = rows.length === 0 ? 0 : Math.min(highlight, rows.length - 1);

  useEffect(() => {
    document.getElementById(`search-row-${bounded}`)?.scrollIntoView({ block: "nearest" });
  }, [bounded, query, rows.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pick = (index: number): void => {
    const row = rows[index];
    if (row === undefined) return;
    row.run();
    onClose();
  };

  const groups: readonly PaletteGroup[] = ["Chats", "Models", "Actions"];
  const activeId = rows.length > 0 ? `search-row-${bounded}` : undefined;

  return createPortal(
    <div className="overlay search-overlay" onClick={onClose}>
      <div className="search-box" onClick={(event) => event.stopPropagation()}>
        <svg
          className="search-glass"
          viewBox="0 0 16 16"
          width="15"
          height="15"
          aria-hidden="true"
        >
          <circle
            cx="7"
            cy="7"
            r="4.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="m10.6 10.6 3 3"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls="search-palette-results"
          {...(activeId !== undefined ? { "aria-activedescendant": activeId } : {})}
          placeholder={models ? "search chats, models, and actions" : "search chats and actions"}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const action = applyPaletteKey(event.key, bounded, rows.length);
            if (action.type === "none") return;
            event.preventDefault();
            if (action.type === "close") {
              event.stopPropagation();
              onClose();
              return;
            }
            if (action.type === "move") setHighlight(action.highlight);
            else pick(bounded);
          }}
        />
        <div className="search-results" id="search-palette-results" role="listbox" aria-label="Search results">
          {rows.length === 0 && (
            <div className="search-empty">No matches</div>
          )}
          {groups.map((group) => {
            const items = rows.flatMap((row, index) => (row.group === group ? [{ row, index }] : []));
            if (items.length === 0) return null;
            return (
              <div key={group} className="search-group" role="group" aria-label={group}>
                <div className="search-group-label" aria-hidden="true">{group}</div>
                {items.map(({ row, index }) => (
                  <button
                    key={row.id}
                    id={`search-row-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === bounded}
                    aria-label={paletteRowLabel(row.name, row.kind)}
                    {...(row.ariaKeyshortcuts.length > 0 ? { "aria-keyshortcuts": row.ariaKeyshortcuts } : {})}
                    className={`search-row${index === bounded ? " hot" : ""}`}
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => pick(index)}
                  >
                    {(row.kind === "chat" || row.kind === "archived chat") && <span className="dot" />}
                    <span className="search-title">{row.name}</span>
                    {row.kind === "archived chat" && <span className="archived-tag">Archived</span>}
                    {row.shortcut.length > 0
                      ? <span className="search-sub">{row.shortcut}</span>
                      : row.detail.length > 0 && <span className="search-sub">{row.detail}</span>}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
