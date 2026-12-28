/**
 * The terminal half of the side stack. The pane owns a strip of tabs; each
 * tab is an xterm view over a main-owned PTY. Detaching a view preserves
 * its shell; only explicitly closing a tab ends it.
 */

import { PaneTabs } from "./PaneTabs.js";
import { TerminalFindState, terminalFindKeyAction, type TerminalFindMatch } from "./terminalFind.js";
import "./chatFind.css";
import { timelineEnabled } from "../timeline.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

/** The shell keeps a terminal's black skin, whatever the app theme is. */
function readTheme(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string, fallback: string): string => {
    const found = style.getPropertyValue(name).trim();
    return found.length > 0 ? found : fallback;
  };
  const background = value("--term-bg", "#000000");
  const foreground = value("--term-fg", "#e6e8f0");
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: "rgba(240, 169, 60, 0.28)",
    // Find keeps focus in its input; the current match must stay lit.
    selectionInactiveBackground: "rgba(240, 169, 60, 0.45)",
  };
}

type TerminalApi = Pick<Window["agenc"], "terminalList" | "terminalStart" | "terminalKill" |
  "onTerminalOpened" | "onTerminalClosed">;
export interface TerminalTab {
  readonly id: string;
  readonly ready: boolean;
  readonly title?: string;
  readonly revision?: number;
  readonly error?: string;
}
interface TerminalPaneSnapshot {
  readonly tabs: readonly TerminalTab[];
  readonly active: string | null;
  readonly error: string | null;
}

/** Main is authoritative. React mount/unmount never starts or kills a view's PTY. */
export class TerminalPaneRegistry {
  #snapshot: TerminalPaneSnapshot = { tabs: [], active: null, error: null };
  #listener: ((snapshot: TerminalPaneSnapshot) => void) | null = null;
  #generation = 0;
  readonly #starts = new Map<string, Promise<boolean>>();

  constructor(private readonly api: TerminalApi, private readonly cwd: string | undefined) {}
  get snapshot(): TerminalPaneSnapshot { return this.#snapshot; }
  #update(snapshot: TerminalPaneSnapshot): void {
    this.#snapshot = snapshot;
    this.#listener?.(snapshot);
  }
  #adopt(info: { id: string; title?: string }, activate = false, reopened = false): void {
    const { id } = info;
    const exists = this.#snapshot.tabs.some(tab => tab.id === id);
    this.#update({ ...this.#snapshot,
      tabs: exists ? this.#snapshot.tabs.map(tab => tab.id === id && reopened
        ? { ...tab, ...(info.title ? { title: info.title } : {}), revision: (tab.revision ?? 0) + 1 } : tab)
        : [...this.#snapshot.tabs, { id, ready: true, ...(info.title ? { title: info.title } : {}) }],
      active: activate || this.#snapshot.active === null ? id : this.#snapshot.active,
    });
  }
  #remove(id: string): void {
    const tabs = this.#snapshot.tabs.filter(tab => tab.id !== id);
    this.#update({ ...this.#snapshot, tabs,
      active: this.#snapshot.active === id ? tabs.at(-1)?.id ?? null : this.#snapshot.active });
  }
  select(id: string): void {
    if (this.#snapshot.tabs.some(tab => tab.id === id)) this.#update({ ...this.#snapshot, active: id });
  }
  connect(listener: (snapshot: TerminalPaneSnapshot) => void): () => void {
    const generation = ++this.#generation;
    this.#listener = listener;
    listener(this.#snapshot);
    // Subscribe before listing: an open/close can race the initial IPC reply.
    const closed = new Set<string>();
    const offOpened = this.api.onTerminalOpened(info => { this.#adopt(info, true, true); });
    const offClosed = this.api.onTerminalClosed(({ id }) => { closed.add(id); this.#remove(id); });
    void this.api.terminalList().then(infos => {
      if (generation !== this.#generation) return;
      for (const info of infos) if (!closed.has(info.id)) this.#adopt(info);
      // Opening an empty panel is the user's request for its first shell.
      // Agent opens already have a registry entry and never reach this path.
      if (this.#snapshot.tabs.length === 0 && closed.size === 0) this.create(this.cwd);
    }).catch((error: unknown) => {
      if (generation === this.#generation) this.#update({ ...this.#snapshot, error: String(error) });
    });
    return () => {
      offOpened();
      offClosed();
      if (generation === this.#generation) { this.#generation += 1; this.#listener = null; }
    };
  }
  create(cwd: string | undefined): void {
    const id = `pty-${crypto.randomUUID()}`;
    this.#update({ ...this.#snapshot, tabs: [...this.#snapshot.tabs, { id, ready: false }], active: id });
    const start = this.api.terminalStart({ id, ...(cwd === undefined ? {} : { cwd }), cols: 100, rows: 28 })
      .then(result => {
        this.#update({ ...this.#snapshot, tabs: this.#snapshot.tabs.map(tab => tab.id === id
          ? { id, ready: result.ok, ...(!result.ok ? { error: result.error } : {}) } : tab) });
        return result.ok;
      }).catch((error: unknown) => {
        this.#update({ ...this.#snapshot, tabs: this.#snapshot.tabs.map(tab => tab.id === id
          ? { id, ready: false, error: String(error) } : tab) });
        return false;
      });
    this.#starts.set(id, start);
    void start.finally(() => { this.#starts.delete(id); });
  }
  async close(id: string): Promise<void> {
    const tab = this.#snapshot.tabs.find(entry => entry.id === id);
    if (tab === undefined) return;
    try {
      const ready = await (this.#starts.get(id) ?? tab.ready);
      if (ready) await this.api.terminalKill(id);
      this.#remove(id);
    } catch (error) {
      this.#update({ ...this.#snapshot, error: String(error) });
    }
  }
}

interface TerminalChunk { readonly data: string; readonly cursor?: number }
/** Cursors count raw UTF-16 characters, including ANSI, exactly as main does. */
export class TerminalOutputReplay {
  #cursor: number | null = null;
  #pending: TerminalChunk[] = [];
  constructor(private readonly write: (text: string) => void) {}
  append(chunk: TerminalChunk): void {
    if (this.#cursor === null) { this.#pending.push(chunk); return; }
    if (chunk.cursor === undefined) { this.write(chunk.data); return; }
    if (chunk.cursor <= this.#cursor) return;
    const overlap = Math.max(0, this.#cursor - (chunk.cursor - chunk.data.length));
    this.write(chunk.data.slice(overlap));
    this.#cursor = chunk.cursor;
  }
  attach(snapshot: { readonly text: string; readonly cursor: number }): void {
    if (this.#cursor !== null) return;
    this.write(snapshot.text);
    this.#cursor = snapshot.cursor;
    for (const chunk of this.#pending) this.append(chunk);
    this.#pending = [];
  }
}

/** One shell: its own PTY in main, its own xterm here. */
function TerminalView({
  tab,
  active,
  registerTerm,
}: {
  readonly tab: TerminalTab;
  readonly active: boolean;
  /** The pane's find control reads the active view's buffer through this. */
  readonly registerTerm: (id: string, term: Terminal | null) => void;
}): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const refitRef = useRef<() => void>(() => {});
  const focusRef = useRef<() => void>(() => {});
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || !tab.ready) return;
    const id = tab.id;
    let disposed = false;
    let attached = false;
    let exited = false;
    let exitCode: number | undefined;
    let exitShown = false;

    const term = new Terminal({
      fontFamily:
        '"SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 12,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: true,
      ...(timelineEnabled() ? { screenReaderMode: true } : {}),
      theme: readTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    registerTerm(id, term);
    fit.fit();

    const replay = new TerminalOutputReplay(text => term.write(text));
    const showExit = (): void => {
      if (!attached || !exited || exitShown) return;
      exitShown = true;
      term.write(`\r\n\x1b[38;5;245mExited with code ${exitCode ?? "?"}\x1b[0m\r\n`);
    };
    const showError = (error: unknown): void => {
      if (!disposed) term.write(`\r\n\x1b[31m${String(error)}\x1b[0m\r\n`);
    };
    const offData = window.agenc.onTerminalData((payload) => {
      if (payload.id === id) replay.append(payload);
    });
    const offExit = window.agenc.onTerminalExit((payload) => {
      if (payload.id !== id) return;
      exited = true;
      exitCode = payload.exitCode;
      showExit();
    });

    void window.agenc
      .terminalAttach({
        id,
        cols: term.cols,
        rows: term.rows,
      })
      .then((result) => {
        if (disposed) return;
        replay.attach(result);
        attached = true;
        if (activeRef.current) term.focus();
        exited ||= result.state === "exited";
        if (result.exitCode !== undefined) exitCode = result.exitCode;
        showExit();
      })
      .catch(showError);

    const onInput = term.onData((data) => {
      if (attached && !exited) void window.agenc.terminalWrite(id, data).catch(showError);
    });

    // Size follows the pane: the divider drag, the width toggle and the
    // window resize all land here, and the PTY only learns its size from us.
    const resize = (): void => {
      if (host.clientWidth === 0 || host.clientHeight === 0) return;
      try {
        fit.fit();
      } catch {
        // Zero-sized while animating; the next tick fits it.
      }
      void window.agenc.terminalResize(id, term.cols, term.rows).catch(() => {});
    };
    refitRef.current = resize;
    focusRef.current = () => term.focus();
    if (activeRef.current) {
      if (!timelineEnabled() || !document.activeElement?.closest(".terminal-tab-strip")) term.focus();
      void window.agenc.terminalFocus(id).catch(() => {});
    }
    // A newly opened side pane can still be at zero width during its 260ms
    // transition. Give a user-clicked Run tab focus again once it is visible.
    const focusAfterOpen = tab.title?.startsWith("Run: ") ? window.setTimeout(() => {
      const focused = document.activeElement;
      if (activeRef.current && (focused === document.body || focused?.classList.contains("code-run") || host.contains(focused)))
        term.focus();
    }, 300) : null;
    const observer = new ResizeObserver(resize);
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      if (focusAfterOpen !== null) window.clearTimeout(focusAfterOpen);
      onInput.dispose();
      offData();
      offExit();
      refitRef.current = () => {};
      focusRef.current = () => {};
      registerTerm(id, null);
      term.dispose();
    };
  }, [tab.id, tab.ready, registerTerm]);

  // A hidden view cannot measure itself, so it re-fits when it comes back.
  useEffect(() => {
    if (!active) return;
    refitRef.current();
    if (!timelineEnabled() || !document.activeElement?.closest(".terminal-tab-strip")) focusRef.current();
    if (tab.ready) void window.agenc.terminalFocus(tab.id).catch(() => {});
  }, [active, tab.id, tab.ready, tab.revision]);

  return (
    <div
      className={`terminal-screen ${active ? "" : "hidden"}`}
      ref={hostRef}
      {...(timelineEnabled() ? { id: `terminal-page-${tab.id}`, role: "tabpanel", "aria-label": tab.title ?? "Terminal", "aria-keyshortcuts": "Control+F6", "aria-description": "Control F6 returns to the terminal tabs." } : {})}
    >{!tab.ready && <span role={tab.error ? "alert" : "status"}>{tab.error ?? "Starting terminal…"}</span>}</div>
  );
}

export function TerminalPane({
  cwd,
  wide,
  onToggleWide,
  onClose,
  windowStrip = false,
  trailing = null,
}: {
  readonly cwd: string | undefined;
  /** First pane of the column: its tab row is the window strip beside the chat topbar. */
  readonly windowStrip?: boolean;
  /** Window controls the strip hosts after its own buttons on frameless platforms. */
  readonly trailing?: ReactNode;
  /** The column's width mode; the stack owns it, this only toggles it. */
  readonly wide: boolean;
  readonly onToggleWide: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const look = timelineEnabled();
  const [registry] = useState(() => new TerminalPaneRegistry(window.agenc, cwd));
  const [{ tabs, active, error }, setSnapshot] = useState(registry.snapshot);
  const [agentDriving, setAgentDriving] = useState(false);
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  // Find in the active tab's scrollback. The state object owns the match
  // list; React state only mirrors what the bar shows. Searching reads the
  // xterm buffer and moves the viewport/selection — it never writes to
  // the PTY and never starts or ends a terminal.
  const termsRef = useRef(new Map<string, Terminal>());
  const findStateRef = useRef(new TerminalFindState());
  const findTabRef = useRef<string | null>(null);
  const findOpenRef = useRef(false);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findLabel, setFindLabel] = useState("");
  const activeTab = tabs.find(tab => tab.id === active);

  const revealMatch = useCallback((match: TerminalFindMatch | null, scroll: boolean): void => {
    const term = findTabRef.current === null ? undefined : termsRef.current.get(findTabRef.current);
    if (term === undefined) return;
    if (match === null) { term.clearSelection(); return; }
    if (scroll) term.scrollToLine(match.line);
    term.select(match.column, match.line, match.length);
  }, []);

  const closeFind = useCallback((restoreFocus: boolean): void => {
    const term = findTabRef.current === null ? undefined : termsRef.current.get(findTabRef.current);
    term?.clearSelection();
    findStateRef.current.clear();
    findTabRef.current = null;
    findOpenRef.current = false;
    setFindOpen(false);
    setFindQuery("");
    setFindLabel("");
    if (restoreFocus) term?.focus();
  }, []);

  const registerTerm = useCallback((id: string, term: Terminal | null): void => {
    if (term === null) {
      termsRef.current.delete(id);
      // The tab under an open find closed: its results are gone with it.
      if (findOpenRef.current && findTabRef.current === id) closeFind(false);
    } else {
      termsRef.current.set(id, term);
    }
  }, [closeFind]);

  const openFind = useCallback((): void => {
    if (active === null || !termsRef.current.has(active)) return;
    if (!findOpenRef.current || findTabRef.current !== active) {
      findStateRef.current.clear();
      setFindQuery("");
      setFindLabel("");
    }
    findTabRef.current = active;
    findOpenRef.current = true;
    setFindOpen(true);
    // The input mounts with the bar; focus it once it is in the tree.
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [active]);

  const stepFind = useCallback((delta: 1 | -1): void => {
    revealMatch(findStateRef.current.step(delta), true);
    setFindLabel(findStateRef.current.label);
  }, [revealMatch]);

  // A tab switch leaves the old tab's results behind: close rather than
  // carry positions from one scrollback into another.
  useEffect(() => {
    if (findOpenRef.current && findTabRef.current !== active) closeFind(false);
  }, [active, closeFind]);

  // Output arriving under an open find refreshes the matches from the
  // buffer as it stands, without yanking the viewport to follow it. A
  // resize reflows the buffer just as surely — wrapped rows move, so the
  // selected coordinates stale the same way — and refreshes likewise.
  useEffect(() => {
    if (!findOpen || findTabRef.current === null) return;
    const term = termsRef.current.get(findTabRef.current);
    if (term === undefined) return;
    let timer = 0;
    const scheduleRefresh = (): void => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        revealMatch(findStateRef.current.refresh(term.buffer.active), false);
        setFindLabel(findStateRef.current.label);
      }, 90);
    };
    const writeSubscription = term.onWriteParsed(scheduleRefresh);
    const resizeSubscription = term.onResize(scheduleRefresh);
    return () => {
      window.clearTimeout(timer);
      writeSubscription.dispose();
      resizeSubscription.dispose();
    };
  }, [findOpen, active, revealMatch]);

  useEffect(() => registry.connect(setSnapshot), [registry]);

  useLayoutEffect(() => {
    const selected = tabStripRef.current?.querySelector(".terminal-tab.active");
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs]);

  useEffect(() => {
    return window.agenc.onTerminalAgent(({ driving }) =>
      setAgentDriving(driving),
    );
  }, []);

  const close = (id: string): void => {
    void registry.close(id).then(() => {
      if (registry.snapshot.tabs.length === 0) onClose();
    });
  };

  return (
    <section className="terminal-pane" id={look ? "chat-terminal-pane" : undefined} aria-label={look ? "Terminal" : undefined}
      onKeyDownCapture={event => {
        // Find owns its keys before xterm can turn them into shell input.
        const action = terminalFindKeyAction(event, findOpenRef.current, window.agenc.platform);
        const inFindBar = event.target instanceof Element && event.target.closest(".terminal-find") !== null;
        if (action === "open") {
          event.preventDefault();
          event.stopPropagation();
          openFind();
          return;
        }
        if (action === "close") {
          event.preventDefault();
          event.stopPropagation();
          closeFind(true);
          return;
        }
        if ((action === "next" || action === "previous") && inFindBar) {
          event.preventDefault();
          event.stopPropagation();
          stepFind(action === "next" ? 1 : -1);
          return;
        }
        if (look && event.ctrlKey && event.key === "F6") {
          event.preventDefault();
          event.stopPropagation();
          tabStripRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        }
      }}>
      <div className={`terminal-bar${windowStrip ? " pane-window-strip" : ""}`}>
        <div className="terminal-tab-strip" ref={tabStripRef}>
          {look ? <PaneTabs kind="terminal" active={active} select={id => registry.select(id)} close={close}
            tabs={tabs.map((tab, index) => ({ id: tab.id, label: tab.title ?? (index ? `Terminal ${index + 1}` : "Terminal") }))} />
            : tabs.map((tab, index) => (
            <div
              key={tab.id}
              className={`terminal-tab ${tab.id === active ? "active" : ""}`}
              onClick={() => registry.select(tab.id)}
            >
              <span className="terminal-tab-title" title={tab.title ?? (index === 0 ? "Terminal" : `Terminal ${index + 1}`)}>
                {tab.title ?? (index === 0 ? "Terminal" : `Terminal ${index + 1}`)}
              </span>
              <button
                className="browser-tab-x"
                title="Close this terminal"
                onClick={(event) => {
                  event.stopPropagation();
                  close(tab.id);
                }}
              >
                <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                  <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          ))}
        </div>
        <button
          className="browser-btn tab-add"
          title="New terminal"
          onClick={() => registry.create(cwd)}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <span className="terminal-spacer" />
        {agentDriving && (
          <span className="browser-agent" title="The agent is typing in this shell">
            <span className="dot" />
            agent
          </span>
        )}
        <button
          className="browser-btn"
          title="Find in terminal"
          aria-label="Find in terminal"
          disabled={activeTab === undefined || !activeTab.ready}
          onClick={openFind}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m10.5 10.5 3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="browser-btn"
          title={wide ? "Narrow the panel" : "Widen the panel"}
          onClick={onToggleWide}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            {wide ? (
              <path
                d="M9.5 3.5 6 8l3.5 4.5M13 3.5v9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <path
                d="M6.5 3.5 10 8l-3.5 4.5M3 3.5v9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
        <button className="browser-btn" title="Close terminal" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        {trailing}
      </div>
      {findOpen && (
        <div className="scoped-find terminal-find" role="search" aria-label="Find in terminal">
          <input
            ref={findInputRef}
            type="search"
            placeholder="Find in terminal"
            aria-label="Find in terminal"
            value={findQuery}
            onChange={event => {
              const query = event.target.value;
              setFindQuery(query);
              const term = findTabRef.current === null ? undefined : termsRef.current.get(findTabRef.current);
              if (term === undefined) return;
              revealMatch(findStateRef.current.search(term.buffer.active, query), true);
              setFindLabel(findStateRef.current.label);
            }}
          />
          <output aria-live="polite">{findLabel}</output>
          <button type="button" title="Previous match" aria-label="Previous match"
            onMouseDown={event => event.preventDefault()} onClick={() => stepFind(-1)}>↑</button>
          <button type="button" title="Next match" aria-label="Next match"
            onMouseDown={event => event.preventDefault()} onClick={() => stepFind(1)}>↓</button>
          <button type="button" title="Close find" aria-label="Close find"
            onMouseDown={event => event.preventDefault()} onClick={() => closeFind(true)}>×</button>
        </div>
      )}
      {error !== null && <div role="alert">{error}</div>}
      {window.agenc.platform === "win32" && <p className="routines-muted">Desktop controls for agents are unavailable on Windows.</p>}
      {tabs.map((tab) => (
        <TerminalView key={`${tab.id}:${tab.revision ?? 0}`} tab={tab} active={tab.id === active} registerTerm={registerTerm} />
      ))}
    </section>
  );
}
