import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { MOTION } from "../motion.js";
import type { SearchEntry } from "../settingsSearch.js";
import { isInputButton, useTypeToBox, visibleOverlay } from "../typeToComposer.js";
import "./settings-search.css";

const RESULTS_CLASS = "settings-search-results";

/**
 * Typing from the results goes on with the query; typing from anywhere else
 * starts a new one, so the old words do not stick to the new search.
 */
export function takeTyping(
  box: Pick<HTMLInputElement, "value" | "select" | "setSelectionRange">,
  from: Pick<Element, "closest"> | null,
): void {
  if (from?.closest(`.${RESULTS_CLASS}`) != null) {
    const end = box.value.length;
    box.setSelectionRange(end, end);
  } else {
    box.select();
  }
}

function SearchGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m10.6 10.6 3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The search at the top of the Settings nav. While it holds words the nav's
 * sections give way to the settings that match; picking one opens its
 * section on that row. Cmd/Ctrl+F focuses it, Escape clears it, and a
 * character typed while nothing that takes typing has focus lands in it.
 */
export function SettingsSearch({ query, results, picked, onQueryChange, onPick, icon }: {
  readonly query: string;
  readonly results: readonly SearchEntry[];
  /** The key of the result picked last, while it is on the list. */
  readonly picked: string | null;
  readonly onQueryChange: (query: string) => void;
  readonly onPick: (entry: SearchEntry) => void;
  readonly icon: (entry: SearchEntry) => ReactNode;
}): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Enter picks when it is let go: focus then moves into the row, and a held
  // Enter must not go on to press the control it lands on.
  const enterDown = useRef<EventTarget | null>(null);
  const [fieldFocused, setFieldFocused] = useState(false);
  const listId = useId();
  const searching = query.trim().length > 0;

  // The chat's own rule (typeToComposer.ts): Space still presses a focused control.
  useTypeToBox(inputRef, true, takeTyping);

  useEffect(() => {
    const mac = window.agenc.platform === "darwin";
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primary || event.key.toLowerCase() !== "f" || visibleOverlay()) return;
      const input = inputRef.current;
      if (input === null) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const buttons = (): HTMLButtonElement[] =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);

  const clear = (): void => {
    onQueryChange("");
    inputRef.current?.focus();
  };

  const armEnter = (event: KeyboardEvent<HTMLElement>): void => {
    event.preventDefault();
    if (!event.repeat && !event.nativeEvent.isComposing) enterDown.current = event.currentTarget;
  };

  const releasedEnter = (event: KeyboardEvent<HTMLElement>): boolean => {
    const armed = event.key === "Enter" && enterDown.current === event.currentTarget;
    if (event.key === "Enter") enterDown.current = null;
    return armed;
  };

  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (query.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      onQueryChange("");
    } else if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      buttons()[0]?.focus();
    } else if (event.key === "Enter") {
      armEnter(event);
    }
  };

  const onFieldKeyUp = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (releasedEnter(event) && results[0] !== undefined) onPick(results[0]);
  };

  const onListKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      clear();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const all = buttons();
      if (!all.includes(document.activeElement as HTMLButtonElement)) return;
      event.preventDefault();
      all[event.key === "Home" ? 0 : all.length - 1]?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? Math.min(at + 1, list.length - 1) : at - 1;
    if (next < 0) inputRef.current?.focus();
    else list[next]?.focus();
  };

  return (
    <>
      <div className="settings-search">
        <SearchGlyph />
        <input
          ref={inputRef}
          type="search"
          enterKeyHint="search"
          aria-label="Search settings"
          aria-controls={searching ? listId : undefined}
          placeholder="Search settings"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onFieldKey}
          onKeyUp={onFieldKeyUp}
          onFocus={() => setFieldFocused(true)}
          onBlur={() => setFieldFocused(false)}
        />
        {query.length > 0 && (
          <button type="button" className="settings-search-clear" aria-label="Clear search" onClick={clear}>
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
              <path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
      {searching && (
        <div ref={listRef} id={listId} className={RESULTS_CLASS} aria-label="Matching settings" role="group" onKeyDown={onListKey}>
          {results.map((entry, index) => (
            <button
              key={entry.key}
              type="button"
              className={`settings-search-result${fieldFocused && index === 0 ? " is-next" : ""}`}
              aria-label={entry.isSection ? entry.name : `${entry.name}, ${entry.sectionLabel}`}
              aria-current={picked === entry.key ? "true" : undefined}
              onClick={() => onPick(entry)}
              onKeyDown={(event) => { if (event.key === "Enter") armEnter(event); }}
              onKeyUp={(event) => { if (releasedEnter(event)) onPick(entry); }}
            >
              <span className="settings-search-result-icon">{icon(entry)}</span>
              <span className="settings-search-result-text">
                <span className="settings-search-result-name">{entry.name}</span>
                {!entry.isSection && <span className="settings-search-result-section">{entry.sectionLabel}</span>}
              </span>
            </button>
          ))}
          {results.length === 0 && <p className="settings-search-empty" aria-hidden="true">No settings match</p>}
        </div>
      )}
      <p className="visually-hidden" role="status">
        {!searching ? "" : results.length === 0 ? "No settings match" : results.length === 1 ? "1 setting" : `${results.length} settings`}
      </p>
    </>
  );
}

/** How long a picked row stays lit: in, a pause to find it, out. */
export const SEARCH_HIT_MS = MOTION.text * 3;
/** How long a row that loads after its section opens is waited for. */
const ROW_WAIT_MS = 1500;

const hitTimers = new WeakMap<HTMLElement, number>();

function shown(element: Element): boolean {
  return element.getClientRects().length > 0 && element.closest("[inert]") === null;
}

function rowsFor(scroller: HTMLElement, key: string): HTMLElement[] {
  return Array.from(scroller.querySelectorAll<HTMLElement>(`[data-setting="${CSS.escape(key)}"]`)).filter(shown);
}

function unlight(rows: readonly HTMLElement[]): void {
  for (const row of rows) {
    window.clearTimeout(hitTimers.get(row));
    row.removeAttribute("data-search-hit");
  }
}

function light(rows: readonly HTMLElement[]): void {
  unlight(rows);
  for (const row of rows) {
    // Picked again: start the fade over.
    void row.offsetWidth;
    row.setAttribute("data-search-hit", "");
    hitTimers.set(row, window.setTimeout(() => row.removeAttribute("data-search-hit"), SEARCH_HIT_MS));
  }
}

function center(scroller: HTMLElement, row: HTMLElement): void {
  const frame = scroller.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const top = box.top - frame.top + scroller.scrollTop;
  scroller.scrollTop = box.height >= frame.height * 0.8
    ? top - 24
    : top - (frame.height - box.height) / 2;
}

const CONTROL = "button:not(:disabled), a[href], input:not(:disabled):not([type='hidden']), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * Focus goes to the row's first control, ready for Space or Tab; a row with none
 * leaves focus where it is. A helper beside a value (an input button) is passed over.
 */
function focusRow(rows: readonly HTMLElement[]): void {
  const control = rows.flatMap((row) => Array.from(row.querySelectorAll<HTMLElement>(CONTROL)))
    .find((element) => !isInputButton(element) && shown(element));
  control?.focus({ preventScroll: true });
}

function show(scroller: HTMLElement, rows: readonly HTMLElement[]): void {
  center(scroller, rows[0]!);
  light(rows);
  focusRow(rows);
}

/**
 * Brings the picked row into view and lights it. A row that loads after its
 * section opens (a project's settings) is waited for. One that is not shown in
 * this state (no project open, a setting off) lands on the row it sits under
 * at once, and moves on to the row if it still shows up. Returns a stop.
 */
export function revealSetting(scroller: HTMLElement, entry: SearchEntry): () => void {
  if (entry.isSection) {
    scroller.scrollTop = 0;
    return () => undefined;
  }
  let done = false;
  let parent: readonly HTMLElement[] = [];
  const observer = new MutationObserver(() => attempt());
  const stop = (): void => {
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
  };
  const timer = window.setTimeout(() => {
    if (done) return;
    stop();
    if (parent.length === 0) scroller.scrollTop = 0;
  }, ROW_WAIT_MS);
  const attempt = (): void => {
    if (done) return;
    const rows = rowsFor(scroller, entry.key);
    if (rows.length > 0) {
      stop();
      unlight(parent);
      show(scroller, rows);
      return;
    }
    if (parent.length === 0 && entry.under !== undefined) {
      parent = rowsFor(scroller, entry.under);
      if (parent.length > 0) show(scroller, parent);
    }
  };
  attempt();
  if (!done) {
    observer.observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "inert", "style"] });
  }
  return stop;
}
