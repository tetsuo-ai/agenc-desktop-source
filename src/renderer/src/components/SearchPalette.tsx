/**
 * Session search: a centered command-palette popup. Type to filter by
 * title or folder, arrows to move, Enter to open, Esc to close.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBrowserSuspension } from "../useBrowserSuspension.js";

import type { SessionInfo } from "../../../shared/types.js";
import { sessionLabel } from "../store.js";
import { displayTitle, isLeakedPrefixTitle } from "../sessionMeta.js";
import type { SessionMetaMap } from "../sessionMeta.js";

export interface SearchPaletteModel {
  readonly id: string;
  readonly label: string;
}

export type SearchPaletteItem =
  | { readonly kind: "session"; readonly session: SessionInfo }
  | { readonly kind: "model"; readonly model: SearchPaletteModel };

export function searchItemKey(item: SearchPaletteItem): string {
  return item.kind === "session" ? `session:${item.session.sessionId}` : `model:${item.model.id}`;
}

export function sessionSearchLabel(session: SessionInfo, sessionMeta: SessionMetaMap): string {
  const title = sessionMeta[session.sessionId]?.title;
  return title !== undefined && !isLeakedPrefixTitle(title)
    ? displayTitle(title)
    : sessionLabel(session);
}

export function filterSearchPaletteResults(input: {
  readonly query: string;
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly models?: readonly SearchPaletteModel[];
}): { readonly results: readonly SessionInfo[]; readonly modelResults: readonly SearchPaletteModel[]; readonly items: readonly SearchPaletteItem[] } {
  const needle = input.query.trim().toLowerCase();
  const matches = (session: SessionInfo): boolean =>
    needle.length === 0 ||
    sessionSearchLabel(session, input.sessionMeta).toLowerCase().includes(needle) ||
    (session.cwd ?? "").toLowerCase().includes(needle);
  // Archived sessions are still findable, just ranked behind the sessions
  // the user has not tucked away, so an active chat never loses its spot
  // to one that was deliberately hidden.
  const active: SessionInfo[] = [];
  const archived: SessionInfo[] = [];
  for (const session of input.sessions) {
    if (!matches(session)) continue;
    (input.sessionMeta[session.sessionId]?.archived === true ? archived : active).push(session);
  }
  const results = [...active, ...archived].slice(0, 8);
  const modelResults = needle
    ? input.models
        ?.filter(
          (model) =>
            model.id.toLowerCase().includes(needle) ||
            model.label.toLowerCase().includes(needle),
        )
        .slice(0, 8) ?? []
    : [];
  const items: SearchPaletteItem[] = [
    ...results.map((session): SearchPaletteItem => ({ kind: "session", session })),
    ...modelResults.map((model): SearchPaletteItem => ({ kind: "model", model })),
  ];
  return { results, modelResults, items };
}

export function resolveSearchHighlightIndex(
  items: readonly SearchPaletteItem[],
  selectedKey: string | null,
): number {
  if (items.length === 0) return -1;
  if (selectedKey !== null) {
    const found = items.findIndex((item) => searchItemKey(item) === selectedKey);
    if (found >= 0) return found;
  }
  return 0;
}

export function moveSearchHighlightKey(
  items: readonly SearchPaletteItem[],
  selectedKey: string | null,
  direction: "down" | "up",
): string | null {
  if (items.length === 0) return null;
  const current = resolveSearchHighlightIndex(items, selectedKey);
  const next =
    direction === "down"
      ? Math.min(current + 1, items.length - 1)
      : Math.max(current - 1, 0);
  return searchItemKey(items[next]!);
}

export function formatSearchSessionRow(
  session: SessionInfo,
  index: number,
  sessionMeta: SessionMetaMap,
  hideChatNames: boolean,
): { readonly title: string; readonly subtitle: string } {
  if (hideChatNames) {
    return {
      title: `Chat ${index + 1}`,
      subtitle: "Hidden",
    };
  }
  return {
    title: sessionSearchLabel(session, sessionMeta),
    subtitle: (session.cwd ?? "").split("/").filter(Boolean).pop() ?? "",
  };
}

export interface SearchPaletteProps {
  readonly models?: readonly SearchPaletteModel[];
  readonly onPickModel?: (id: string) => void;
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly onPick: (session: SessionInfo) => void;
  readonly onClose: () => void;
  /** Temporary local-only initial state for Hide chat names (defaults to false, never persisted). */
  readonly initialHideChatNames?: boolean;
  /** Temporary local-only initial query (defaults to "", never persisted). */
  readonly initialQuery?: string;
}

export function SearchPaletteContent({
  models,
  onPickModel,
  sessions,
  sessionMeta,
  onPick,
  onClose,
  initialHideChatNames = false,
  initialQuery = "",
}: SearchPaletteProps): ReactNode {
  const [query, setQuery] = useState(initialQuery);
  const [hideChatNames, setHideChatNames] = useState(initialHideChatNames);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const { results, modelResults, items } = useMemo(
    () => filterSearchPaletteResults({ query, sessions, sessionMeta, models }),
    [query, sessions, sessionMeta, models],
  );

  const count = items.length;
  const highlight = resolveSearchHighlightIndex(items, selectedKey);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="overlay search-overlay" onClick={onClose}>
      <div className="search-box" onClick={(event) => event.stopPropagation()}>
        <div className="search-header">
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
            placeholder={models ? "search chats and models" : "search sessions ..."}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelectedKey(moveSearchHighlightKey(items, selectedKey, "down"));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelectedKey(moveSearchHighlightKey(items, selectedKey, "up"));
              } else if (event.key === "Enter" && highlight >= 0) {
                const picked = items[highlight];
                if (picked?.kind === "session") {
                  onPick(picked.session);
                  onClose();
                } else if (picked?.kind === "model") {
                  onPickModel?.(picked.model.id);
                  onClose();
                }
              }
            }}
          />
          <button
            type="button"
            className="search-privacy-toggle"
            aria-pressed={hideChatNames}
            onClick={() => setHideChatNames((hidden) => !hidden)}
          >
            {hideChatNames ? "Show chat names" : "Hide chat names"}
          </button>
        </div>
        <div className="search-results">
          {count === 0 && (
            <div className="search-empty">{models ? "No matches" : "No sessions match"}</div>
          )}
          {results.map((session, index) => {
            const archived = sessionMeta[session.sessionId]?.archived === true;
            const row = formatSearchSessionRow(session, index, sessionMeta, hideChatNames);
            const itemKey = `session:${session.sessionId}`;
            return (
              <button
                key={session.sessionId}
                className={`search-row ${index === highlight ? "hot" : ""}`}
                onMouseEnter={() => setSelectedKey(itemKey)}
                onClick={() => {
                  onPick(session);
                  onClose();
                }}
              >
                <span className="dot" />
                <span className="search-title">{row.title}</span>
                {archived && !hideChatNames && <span className="archived-tag">Archived</span>}
                <span className="search-sub">{row.subtitle}</span>
              </button>
            );
          })}
          {modelResults.map((model, index) => {
            const itemIndex = index + results.length;
            const itemKey = `model:${model.id}`;
            return (
              <button
                key={model.id}
                className={`search-row ${itemIndex === highlight ? "hot" : ""}`}
                onMouseEnter={() => setSelectedKey(itemKey)}
                onClick={() => {
                  onPickModel?.(model.id);
                  onClose();
                }}
              >
                <span className="search-title">{model.label}</span>
                <span className="search-sub">model</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function SearchPalette(props: SearchPaletteProps): ReactNode {
  useBrowserSuspension(true);
  return createPortal(<SearchPaletteContent {...props} />, document.body);
}
