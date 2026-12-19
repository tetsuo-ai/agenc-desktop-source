/**
 * Session search: a centered command-palette popup. Type to filter by
 * title or folder, arrows to move, Enter to open, Esc to close. When the
 * app passes actions, an Actions group follows the chats (and models), so
 * the same keys run "New chat", "Open Settings" and the rest.
 */

import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBrowserSuspension } from "../useBrowserSuspension.js";

import type { SessionInfo } from "../../../shared/types.js";
import { sessionLabel } from "../store.js";
import { displayTitle, isLeakedPrefixTitle } from "../sessionMeta.js";
import type { SessionMetaMap } from "../sessionMeta.js";
import { matchPaletteActions, type PaletteAction } from "../paletteActions.js";

export function SearchPalette({
  models, onPickModel,
  actions,
  sessions,
  sessionMeta,
  onPick,
  onClose,
}: {
  readonly models?: readonly { id: string; label: string }[];
  readonly onPickModel?: (id: string) => void;
  /** Things the palette can do, listed after the chats; left out, it only finds chats (and models). */
  readonly actions?: readonly PaletteAction[];
  readonly sessions: readonly SessionInfo[];
  readonly sessionMeta: SessionMetaMap;
  readonly onPick: (session: SessionInfo) => void;
  readonly onClose: () => void;
}): ReactNode {
  useBrowserSuspension(true);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);

  const labelOf = (session: SessionInfo): string => {
    const title = sessionMeta[session.sessionId]?.title;
    return title !== undefined && !isLeakedPrefixTitle(title)
      ? displayTitle(title)
      : sessionLabel(session);
  };

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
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
      (sessionMeta[session.sessionId]?.archived === true ? archived : active).push(
        session,
      );
    }
    return [...active, ...archived].slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sessions, sessionMeta]);

  const needle = query.trim().toLowerCase();
  const modelResults = needle ? models?.filter(model => model.id.toLowerCase().includes(needle) || model.label.toLowerCase().includes(needle)).slice(0, 8) ?? [] : [];
  const actionResults = actions ? matchPaletteActions(actions, query) : [];
  const actionStart = results.length + modelResults.length;
  const count = actionStart + actionResults.length;
  const listId = useId();
  const rowId = (index: number): string => `${listId}-row-${index}`;
  const runAction = (action: PaletteAction): void => {
    onClose();
    action.run();
  };

  useEffect(() => {
    setHighlight(0);
  }, [query]);

  // With actions after the chats, the highlighted row can sit below the fold: keep it in view.
  useEffect(() => {
    if (count === 0) return;
    document.getElementById(rowId(Math.min(highlight, count - 1)))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, count]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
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
        <input
          autoFocus
          type="text"
          placeholder={
            actions
              ? models ? "search chats, models and actions" : "search chats and actions"
              : models ? "search chats and models" : "search sessions ..."
          }
          role="combobox"
          {...(actions ? { "aria-label": "Search chats and actions" } : {})}
          aria-expanded={count > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          {...(count > 0 ? { "aria-activedescendant": rowId(Math.min(highlight, count - 1)) } : {})}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setHighlight((h) => Math.min(h + 1, count - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight((h) => Math.max(h - 1, 0));
            } else if (event.key === "Enter") {
              const picked = results[highlight];
              if (picked !== undefined) {
                onPick(picked);
                onClose();
              } else {
                const model = modelResults[highlight - results.length];
                if (model) { onPickModel?.(model.id); onClose(); }
                const action = actionResults[highlight - actionStart];
                if (action) runAction(action);
              }
            }
          }}
        />
        <div className="search-results" id={listId} role="listbox" aria-label="Results">
          {count === 0 && (
            <div className="search-empty" role="status">{models || actions ? "No matches" : "No sessions match"}</div>
          )}
          {results.map((session, index) => {
            const archived = sessionMeta[session.sessionId]?.archived === true;
            return (
              <button
                key={session.sessionId}
                id={rowId(index)}
                role="option"
                aria-selected={index === highlight}
                aria-label={`${labelOf(session)}, chat${archived ? ", archived" : ""}`}
                className={`search-row ${index === highlight ? "hot" : ""}`}
                onMouseEnter={() => setHighlight(index)}
                onClick={() => {
                  onPick(session);
                  onClose();
                }}
              >
                <span className="dot" />
                <span className="search-title">{labelOf(session)}</span>
                {archived && <span className="archived-tag">Archived</span>}
                <span className="search-sub">
                  {(session.cwd ?? "").split("/").filter(Boolean).pop() ?? ""}
                </span>
              </button>
            );
          })}
          {modelResults.map((model, index) => <button key={model.id}
            id={rowId(index + results.length)} role="option" aria-selected={index + results.length === highlight}
            aria-label={`${model.label}, model`}
            className={`search-row ${index + results.length === highlight ? "hot" : ""}`}
            onMouseEnter={() => setHighlight(index + results.length)} onClick={() => { onPickModel?.(model.id); onClose(); }}>
            <span className="search-title">{model.label}</span><span className="search-sub">model</span>
          </button>)}
          {actionResults.length > 0 && (
            <div className="search-group" role="group" aria-labelledby={`${listId}-actions`}>
              <div className="search-group-label" id={`${listId}-actions`} aria-hidden="true">Actions</div>
              {actionResults.map((action, index) => {
                const at = actionStart + index;
                return (
                  <button
                    key={action.id}
                    id={rowId(at)}
                    role="option"
                    aria-selected={at === highlight}
                    aria-label={`${action.label}, action${action.keys ? `, ${action.keys.join("+")}` : ""}`}
                    data-action={action.id}
                    className={`search-row search-action ${at === highlight ? "hot" : ""}`}
                    onMouseEnter={() => setHighlight(at)}
                    onClick={() => runAction(action)}
                  >
                    <svg className="search-action-mark" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="search-action-name">{action.label}</span>
                    {action.keys && (
                      <span className="search-keys" aria-hidden="true">
                        {action.keys.map((key) => <kbd key={key}>{key}</kbd>)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
