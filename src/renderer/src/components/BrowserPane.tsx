/**
 * Chrome around the in-app browser. The page itself is a native view
 * owned by the main process and layered over this component, so all this
 * renders is the toolbar plus a placeholder whose rect is reported back
 * to main on every resize. Same pane the agent drives through MCP: when
 * a tool call runs, the header says so.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { timelineEnabled } from "../timeline.js";
import { usePaneFocus } from "../chatKeyboard.js";
import { PaneTabs, repeatedTabNames } from "./PaneTabs.js";
import { ChatDialog } from "./ModalOverlay.js";
import type { BrowserPaneState, BrowserSite } from "../../../shared/types.js";
import { acquireBrowserCover, useBrowserSuspension } from "../useBrowserSuspension.js";
import { watchNativeOverlays } from "../nativeOverlayGuard.js";
import "./browser-still.css";

const PLACEHOLDER_TABS = [
  { id: "", title: "New tab", url: "", loading: false },
] as const;

/** Blank pages are the app's plumbing, not something to show the user. */
function isBlank(url: string): boolean {
  return url.length === 0 || url === "about:blank";
}

/** A tab reads as its title, its host, or the empty-tab label. */
function tabLabel(tab: {
  readonly title: string;
  readonly url: string;
}): string {
  if (isBlank(tab.url)) return "New tab";
  if (tab.title.trim().length > 0 && tab.title !== "about:blank") {
    return tab.title;
  }
  try {
    const { hostname } = new URL(tab.url);
    if (hostname.length > 0) return hostname;
  } catch {
    // about:blank and friends have no host.
  }
  return "New tab";
}

/** Sites the panel has loaded, with a switch to keep each one out. */
function SitesDialog({
  sites,
  onToggle,
  onClear,
  onClose,
}: {
  readonly sites: readonly BrowserSite[];
  readonly onToggle: (origin: string, blocked: boolean) => void;
  readonly onClear: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const look = timelineEnabled();
  const content = (
    <div
      className="dialog sites-dialog"
      onClick={(event) => event.stopPropagation()}
    >
      <h2>Sites in the browser panel</h2>
      <p className="dialog-sub">
        Everything this panel has loaded, yours and the agent&apos;s. Blocking
        a site stops it loading here, including redirects into it.
      </p>
      <div className="sites-list">
        {sites.length === 0 ? (
          <div className="sites-empty">Nothing loaded yet.</div>
        ) : (
          sites.map((site) => (
            <div className="sites-row" key={site.origin}>
              <span className="sites-origin">{site.origin}</span>
              <button
                className={`btn-secondary ${site.blocked ? "danger" : ""}`}
                aria-label={look ? `Block ${site.origin}` : undefined} aria-pressed={look ? site.blocked : undefined}
                onClick={() => onToggle(site.origin, !site.blocked)}
              >
                {site.blocked ? "Blocked" : "Block"}
              </button>
            </div>
          ))
        )}
      </div>
      <div className="dialog-actions">
        <button className="btn-secondary" onClick={onClear}>
          Clear browsing data
        </button>
        <button className="btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
  return look ? <ChatDialog className="dialog-backdrop" label="Sites in the browser panel" onClose={onClose}>{content}</ChatDialog>
    : createPortal(<div className="dialog-backdrop" onClick={onClose}>{content}</div>, document.body);
}

export function BrowserPane({
  state,
  wide,
  pulse,
  onToggleWide,
  onClose,
  windowStrip = false,
  trailing = null,
}: {
  readonly state: BrowserPaneState;
  /** First pane of the column: its tab row is the window strip beside the chat topbar. */
  readonly windowStrip?: boolean;
  /** Window controls the strip hosts after its own buttons on frameless platforms. */
  readonly trailing?: ReactNode;
  /** The column's width mode; the stack owns it, this only toggles it. */
  readonly wide: boolean;
  /** Changes whenever the column moves, so the native view re-glues. */
  readonly pulse: number;
  readonly onToggleWide: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const look = timelineEnabled();
  usePaneFocus("chat-browser-pane", '[role="tab"][aria-selected="true"]', look);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const reportRef = useRef<() => void>(() => {});
  const stateRef = useRef(state);
  stateRef.current = state;
  const [draft, setDraft] = useState(state.url);
  const [editing, setEditing] = useState(false);
  const [sites, setSites] = useState<readonly BrowserSite[] | null>(null);
  /**
   * Why the last address failed, and the pane URL at the time. Clearing on
   * any url change raced the failure itself: a failed load still pushes its
   * own url, which wiped the message the instant it appeared.
   */
  const [navError, setNavError] = useState<{
    readonly at: string;
    readonly message: string;
  } | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return window.agenc.onBrowserSites(() => {
      void window.agenc
        .browserSites()
        .then(setSites)
        .catch(() => setSites([]));
    });
  }, []);

  // A renderer modal also sits under the native view, so the page steps
  // aside while the dialog is up.
  useBrowserSuspension(!look && sites !== null);

  // Cards, prompts and menus that reach the page would sit under the native
  // view: the page steps aside for them and a still of it stays in place.
  const paneRef = useRef<HTMLElement | null>(null);
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => window.agenc.onBrowserCover?.(setStill), []);
  useEffect(() => {
    if (!state.visible) return;
    return watchNativeOverlays(() => frameRef.current, () => paneRef.current, acquireBrowserCover);
  }, [state.visible]);

  // Keep the native view glued to the placeholder.
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const report = (): void => {
      const rect = frame.getBoundingClientRect();
      void window.agenc.browserBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    reportRef.current = report;
    report();
    const observer = new ResizeObserver(report);
    observer.observe(frame);
    window.addEventListener("resize", report);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", report);
    };
  }, []);

  // ResizeObserver alone lands a frame or two behind a running transition,
  // which reads as the page lagging inside its own pane. Every time the
  // column moves, drive the bounds from rAF until it settles.
  useEffect(() => {
    let frame = 0;
    let stop = 0;
    const tick = (): void => {
      reportRef.current();
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    stop = window.setTimeout(() => window.cancelAnimationFrame(frame), 600);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(stop);
    };
  }, [pulse]);

  useEffect(() => {
    if (!editing) setDraft(isBlank(state.url) ? "" : state.url);
  }, [state.url, editing]);

  // Only a move to a different page clears it, never the failed load's own.
  useEffect(() => {
    setNavError((current) =>
      current !== null && current.at !== state.url ? null : current,
    );
  }, [state.url]);

  const tabs = useMemo(() => (state.tabs.length ? state.tabs : PLACEHOLDER_TABS)
    .map(tab => ({ id: tab.id, label: tabLabel(tab) })), [state.tabs]);
  const names = useMemo(() => look ? [] : repeatedTabNames(tabs.map(tab => tab.label)), [look, tabs]);

  const go = (): void => {
    const url = draft.trim();
    if (url.length === 0) return;
    setNavError(null);
    // A failed load used to be swallowed here, so a bad address looked like
    // a dead address bar. Say what went wrong instead.
    void window.agenc.browserNavigate(url).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      setNavError({
        at: stateRef.current.url,
        message: detail.replace(/^Error invoking remote method '[^']*':\s*/, ""),
      });
    });
    setEditing(false);
  };

  return (
    <section ref={paneRef} className="browser-pane" id={look ? "chat-browser-pane" : undefined} aria-label={look ? "Browser" : undefined}>
      <div className={`browser-tabs${windowStrip ? " pane-window-strip" : ""}`}>
        <div className="browser-tab-strip">
          {look ? <PaneTabs kind="browser" active={state.activeTabId} tabs={tabs}
            select={id => void window.agenc.browserSelectTab(id)} close={id => void window.agenc.browserCloseTab(id)} />
            : tabs.map((tab, index) => (
            <div
              key={tab.id}
              className={`browser-tab ${tab.id === state.activeTabId ? "active" : ""}`}
              onClick={() => {
                if (tab.id.length > 0) void window.agenc.browserSelectTab(tab.id);
              }}
            >
              {/* No handler of its own: the click reaches the tab, whose padding selects it too. */}
              <button type="button" className="browser-tab-title" aria-label={names[index] ?? undefined}>{tab.label}</button>
              {(
                <button
                  className="browser-tab-x"
                  title="Close tab"
                  aria-label={names[index] ? `Close ${names[index]}` : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    void window.agenc.browserCloseTab(tab.id);
                  }}
                >
                  <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
                    <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </button>
              )}
            </div>
          ))}
          <button
            className="browser-btn tab-add"
            title="New tab"
            onClick={() => {
              // A blank tab has nowhere to look but the address bar, so put
              // the caret there and let the ring say so.
              void window.agenc
                .browserNewTab()
                .then(() => urlRef.current?.focus())
                .catch(() => {});
            }}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
              <path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <span className="browser-tabs-spacer" />
        <button
          className="browser-btn"
          title="Browser options" aria-haspopup={look ? "menu" : undefined}
          onClick={() => void window.agenc.browserMenu("options")}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="8" cy="3.2" r="1.3" fill="currentColor" />
            <circle cx="8" cy="8" r="1.3" fill="currentColor" />
            <circle cx="8" cy="12.8" r="1.3" fill="currentColor" />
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
        <button className="browser-btn" title="Close browser" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        {trailing}
      </div>
      <div className="browser-bar">
        <button
          className="browser-btn"
          title="Back"
          disabled={!state.canGoBack}
          onClick={() => void window.agenc.browserBack()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          className="browser-btn"
          title="Forward"
          disabled={!state.canGoForward}
          onClick={() => void window.agenc.browserForward()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          className="browser-btn"
          title="Reload"
          onClick={() => void window.agenc.browserReload()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M13 8a5 5 0 1 1-1.6-3.7M13 3v2.2h-2.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <input
          ref={urlRef}
          className="browser-url"
          value={draft}
          placeholder="Type a URL" aria-label={look ? "Page address" : undefined}
          spellCheck={false}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") go();
            if (event.key === "Escape") {
              setDraft(isBlank(state.url) ? "" : state.url);
              if (look) event.currentTarget.select();
              else event.currentTarget.blur();
            }
          }}
        />
        <button
          aria-pressed={look ? state.annotating : undefined}
          className={`browser-btn ${state.annotating ? "on" : ""}`}
          title="Draw on the page and send it to the chat"
          onClick={() => void window.agenc.browserAnnotate()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M11.2 2.6 13.4 4.8 5.6 12.6 2.6 13.4l.8-3 7.8-7.8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          aria-pressed={look ? state.inspecting : undefined}
          className={`browser-btn ${state.inspecting ? "on" : ""}`}
          title="Pick an element and send it to the chat"
          onClick={() => void window.agenc.browserInspect()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3.4 2.6 12.4 7.2 8.4 8.4 7.2 12.4 3.4 2.6Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          className={`browser-btn ${state.viewport !== "responsive" ? "on" : ""}`}
          title="Viewport" aria-haspopup={look ? "menu" : undefined}
          onClick={() => void window.agenc.browserMenu("viewport")}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <rect x="5" y="2.2" width="6" height="11.6" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M7.2 12.2h1.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        {state.agentDriving && (
          <span className="browser-agent" title="An agent tool is driving this page">
            <span className="dot" />
            agent
          </span>
        )}
      </div>
      {navError !== null && (
        <div className="browser-error" role={look ? "alert" : undefined}>{navError.message}</div>
      )}
      <div className={`browser-frame ${state.loading ? "loading" : ""}`} ref={frameRef}
        {...(look ? { id: "browser-page", role: "tabpanel", "aria-label": state.title || "New tab" } : {})}>
        {state.url.length === 0 || state.url === "about:blank" ? (
          <div className="browser-empty">
            {window.agenc.platform === "win32" ? "Open a page here. Desktop controls for agents are unavailable on Windows."
              : "Open a page here, or let the agent browse: it drives this same pane and you watch it work."}
          </div>
        ) : null}
        {still !== null && <img className="browser-still" src={still} alt="" aria-hidden="true" draggable={false} />}
      </div>
      {sites !== null && (
        <SitesDialog
          sites={sites}
          onToggle={(origin, blocked) => {
            void window.agenc
              .browserBlockSite(origin, blocked)
              .then(setSites)
              .catch(() => {});
          }}
          onClear={() => {
            void window.agenc
              .browserClearData()
              .then(() => window.agenc.browserSites())
              .then(setSites)
              .catch(() => {});
          }}
          onClose={() => setSites(null)}
        />
      )}
    </section>
  );
}
