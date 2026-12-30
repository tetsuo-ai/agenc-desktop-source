/**
 * Session search: a centered command-palette popup. Type to filter by
 * title or folder, arrows to move, Enter to open, Esc to close.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBrowserSuspension } from "../useBrowserSuspension.js";

import type { SessionInfo } from "../../../shared/types.js";
import { sessionLabel } from "../store.js";
import { displayTitle, isLeakedPrefixTitle } from "../sessionMeta.js";
import { PRIVATE_FOLDER_NAME } from "../sidebarModel.js";
import type { SessionMetaMap } from "../sessionMeta.js";
import {
  activateSearchPaletteRow,
  initialSearchPaletteHighlight,
  moveSearchPaletteHighlight,
  reconcileSearchPaletteHighlight,
  searchPaletteHighlightAt,
  searchPaletteHighlightIndex,
  searchPaletteRowAt,
  searchPaletteRows,
} from "./searchPaletteHighlight.js";

export function SearchPalette({
  models, onPickModel,
  sessions,
  sessionMeta,
  onPick,
  onClose,
}: {
  readonly models?: readonly { id: string; label: string }[];
  readonly onPickModel?: (id: string) => void;
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly onPick: (session: SessionInfo) => void;
  readonly onClose: () => void;
}): ReactNode {
  useBrowserSuspension(true);
  const input = useRef<HTMLInputElement>(null);
  const highlightedRow = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [hideChatNames, setHideChatNames] = useState(false);
  const [highlightState, setHighlightState] = useState(initialSearchPaletteHighlight);

  const labelOf = (session: SessionInfo): string => {
    const title = sessionMeta[session.sessionId]?.title;
    return title !== undefined && !isLeakedPrefixTitle(title)
      ? displayTitle(title)
      : sessionLabel(session);
  };

  const needle = query.trim().toLowerCase();
  const results = useMemo(() => {
    const matches = (session: SessionInfo): boolean =>
      needle.length === 0 ||
      labelOf(session).toLowerCase().includes(needle) ||
      (session.cwd ?? "").toLowerCase().includes(needle);
    // Archived sessions are still findable, just ranked behind the sessions
    // the user has not tucked away, so an active chat never loses its spot
    // to one that was deliberately hidden.
    const active: SessionInfo[] = [];
    const archived: SessionInfo[] = [];
    for (const session of sessions) {
      if (!matches(session)) continue;
      if (sessionMeta[session.sessionId]?.archived) {
        if (archived.length < 8) archived.push(session);
      } else {
        active.push(session);
        if (active.length === 8) return active;
      }
    }
    return [...active, ...archived].slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needle, sessions, sessionMeta]);

  const modelResults = useMemo(() => (
    needle
      ? models?.filter(model => model.id.toLowerCase().includes(needle) || model.label.toLowerCase().includes(needle)).slice(0, 8) ?? []
      : []
  ), [models, needle]);
  const rows = useMemo(() => searchPaletteRows(results, modelResults), [results, modelResults]);
  const count = rows.length;
  const highlight = searchPaletteHighlightIndex(highlightState, rows, query);

  useEffect(() => {
    setHighlightState((current) => reconcileSearchPaletteHighlight(current, rows, query));
  }, [query, rows]);

  useEffect(() => {
    highlightedRow.current?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.isComposing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
        <button type="button" className="search-privacy-toggle" aria-pressed={hideChatNames}
          onClick={() => {
            setHideChatNames(hidden => !hidden);
            input.current?.focus();
          }}>
          {hideChatNames ? "Show chat names" : "Hide chat names"}
        </button>
        <input
          ref={input}
          autoFocus
          type="text"
          autoComplete="off"
          aria-label={models ? "Search chats and models" : "Search chats"}
          placeholder={models ? "search chats and models" : "search sessions ..."}
          value={query}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            // A covered chat can change number as the filter narrows. Keep its key if it still matches.
            if (hideChatNames) setHighlightState(current => ({ ...current, query: next, index: 0 }));
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlightState((current) => moveSearchPaletteHighlight(current, rows, query, 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlightState((current) => moveSearchPaletteHighlight(current, rows, query, -1));
            } else if (event.key === "Enter") {
              const activated = searchPaletteRowAt(rows, highlight);
              const didPick = activateSearchPaletteRow(
                activated,
                onPick,
                (model) => onPickModel?.(model.id),
              );
              if (didPick) onClose();
            }
          }}
        />
        <div className="search-results">
          {count === 0 && (
            <div className="search-empty">{models ? "No matches" : "No sessions match"}</div>
          )}
          {results.map((session, index) => {
            const archived = sessionMeta[session.sessionId]?.archived === true;
            return (
              <button
                key={session.sessionId}
                ref={index === highlight ? highlightedRow : undefined}
                className={`search-row ${index === highlight ? "hot" : ""}`}
                onMouseEnter={() => setHighlightState(searchPaletteHighlightAt(query, rows, index))}
                onClick={() => {
                  onPick(session);
                  onClose();
                }}
              >
                <span className="dot" />
                <span className="search-title">{hideChatNames ? `Chat ${index + 1}` : labelOf(session)}</span>
                {!hideChatNames && archived && <span className="archived-tag">Archived</span>}
                <span className="search-sub">
                  {hideChatNames ? "Hidden" : session.privateFolder === true ? PRIVATE_FOLDER_NAME
                    : (session.cwd ?? "").split("/").filter(Boolean).pop() ?? ""}
                </span>
              </button>
            );
          })}
          {modelResults.map((model, index) => <button key={model.id}
            ref={index + results.length === highlight ? highlightedRow : undefined}
            className={`search-row ${index + results.length === highlight ? "hot" : ""}`}
            onMouseEnter={() => setHighlightState(searchPaletteHighlightAt(query, rows, index + results.length))} onClick={() => { onPickModel?.(model.id); onClose(); }}>
            <span className="search-title">{model.label}</span><span className="search-sub">model</span>
          </button>)}
        </div>
      </div>
    </div>,
    document.body,
  );
}
