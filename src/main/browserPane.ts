import { ownValue } from "../shared/ownValue.js";
import type { browserAddressFile } from "./browserAddress.js";
import { BrowserDownloads } from "./browserDownloads.js";
import { plainUserAgent } from "./plainUserAgent.js";
import { evaluateBrowserExpression } from "./browserEvaluation.js";
/**
 * The in-app browser: a native WebContentsView layered inside the window,
 * driven either by the user (URL bar, clicks) or by the agent through the
 * MCP tools in `browserMcp.ts`.
 *
 * Page inspection follows the snapshot+refs pattern rather than dumping
 * DOM: `snapshot()` returns a compact list of interactive elements, each
 * tagged `ref_N`, and the act tools take those refs. That keeps agent
 * context small and survives re-renders better than CSS selectors.
 *
 * The view is a native layer, so the renderer owns only its frame: it
 * measures the placeholder and reports bounds through `setBounds`.
 */

import {
  WebContentsView,
  app,
  dialog,
  session as electronSession,
  shell,
  type BrowserWindow,
  type Rectangle,
  type WebContents,
  type WebPreferences,
} from "electron";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import type { DesktopSurfaceOwner } from "./terminal.js";
import { BrowserPreDispatchError, BrowserCompletedActionError, DesktopNavigationError, isElectronNavigationFailure } from "./navigationError.js";
import { isTextToShow, readTextToShow } from "./generatedMedia.js";
export { DesktopNavigationError } from "./navigationError.js";

/**
 * The agent's browsing lives in its own Chromium session: cookies and
 * storage are isolated from the app, and device-level capabilities stay
 * denied. It is a sandbox for what the page can reach, not a limit on
 * what the agent can do with the page.
 */
/** Matches --radius-surface in the renderer stylesheet. */
const BROWSER_VIEW_CORNER_RADIUS = 12;
const AGENT_BROWSER_GRACE_MS = 1000;
// Chromium can stop loading before the hidden compositor presents the page.
const LOAD_PAINT_MS = 2200;
const AGENT_PARTITION = "persist:agenc-agent-browser";
/** Same isolation, but Chromium drops it when the view goes away. */
const TEMP_PARTITION = "agenc-agent-browser-temp";
const USER_TAB_PERMISSIONS = new Set(["fullscreen"]);

export interface PageSnapshotEntry {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly value?: string;
}

export interface PageSnapshot {
  readonly url: string;
  readonly title: string;
  readonly elements: readonly PageSnapshotEntry[];
}

/** A rectangle in page coordinates, as drawn by the annotation overlay. */
export interface AnnotationRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A tight circle around a button should still show the button. */
function padRegion(region: AnnotationRegion): AnnotationRegion {
  const pad = 16;
  return {
    x: Math.max(0, region.x - pad),
    y: Math.max(0, region.y - pad),
    width: Math.max(48, region.width + pad * 2),
    height: Math.max(48, region.height + pad * 2),
  };
}

export interface BrowserTabState {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly loading: boolean;
}

export interface BrowserState {
  readonly visible: boolean;
  readonly tabs: readonly BrowserTabState[];
  readonly activeTabId: string;
  readonly viewport: ViewportPreset;
  readonly inspecting: boolean;
  readonly annotating: boolean;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** True while an agent tool call is driving the page. */
  readonly agentDriving: boolean;
}

const HOME_URL = "about:blank";
const TEXT_VIEW_PREFIX = `${HOME_URL}?agenc-text=`;

/** Viewport presets the panel can emulate, mirroring a phone and a tablet. */
export type ViewportPreset = "responsive" | "mobile" | "tablet";

const VIEWPORTS: Readonly<Record<ViewportPreset, { width: number; height: number } | null>> = {
  responsive: null,
  mobile: { width: 375, height: 812 },
  tablet: { width: 768, height: 1024 },
};

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

/** Where the text view puts a file's text into its blank page. */
const TEXT_VIEW_WORLD = 1003;

/**
 * A local text file as Chromium draws one (text/plain): its words as text in a pre, so nothing in it can
 * run, and a policy that lets the page load nothing. Electron may defer the script across a navigation,
 * so the isolated world checks its document again before putting any text into the DOM.
 */
function textViewScript(url: string, title: string, text: string): string {
  return `(() => {
    if (location.href !== ${JSON.stringify(url)} || self.origin !== "null") return false;
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "default-src 'none'";
    const scheme = document.createElement("meta");
    scheme.name = "color-scheme";
    scheme.content = "light dark";
    const pre = document.createElement("pre");
    pre.style.cssText = "word-wrap: break-word; white-space: pre-wrap;";
    pre.textContent = ${JSON.stringify(text)};
    document.head.replaceChildren(policy, scheme);
    document.body.replaceChildren(pre);
    document.title = ${JSON.stringify(title)};
    return true;
  })()`;
}

const OVERLAY_WORLD = 1002;
const OVERLAY_MESSAGE = "__agenc_overlay__";
const pickMessageSchema = z.object({ selector: z.string().max(4096), text: z.string().max(400), html: z.string().max(800),
  role: z.string().max(1024), name: z.string().max(4096), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative(), url: z.string().max(8192) }).strict();
const annotationMessageSchema = z.object({ region: z.object({ x1: z.number().finite(), y1: z.number().finite(),
  x2: z.number().finite(), y2: z.number().finite() }).strict().nullable(), scrollX: z.number().finite(), scrollY: z.number().finite() }).strict();

function overlayScript(script: string, nonce: string): string {
  // This closure and its nonce live outside the webpage's JavaScript world.
  return `(() => { const report = (kind, payload = null) => console.log(${JSON.stringify(OVERLAY_MESSAGE + nonce + ":")} + kind + ":" + JSON.stringify(payload)); ${script} })()`;
}

/** Pick an element by hovering it, the way devtools does. */
const INSPECT_SCRIPT = String.raw`(() => {
  if (window.__agencInspect) return;
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #4f8cff;background:rgba(79,140,255,.16);border-radius:2px;transition:all 40ms linear';
  const label = document.createElement('div');
  label.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:#111;color:#eee;font:11px/1.5 ui-monospace,monospace;padding:4px 7px;border-radius:5px;box-shadow:0 4px 14px rgba(0,0,0,.4);white-space:nowrap';
  document.documentElement.append(box, label);
  const describe = (el) => {
    const parts = [el.tagName.toLowerCase()];
    if (el.id) parts.push('#' + el.id);
    const cls = (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className);
    if (typeof cls === 'string' && cls.trim()) parts.push('.' + cls.trim().split(/\s+/).slice(0, 2).join('.'));
    return parts.join('');
  };
  const cssPath = (el) => {
    const out = [];
    for (let node = el; node && node.nodeType === 1 && out.length < 5; node = node.parentElement) {
      out.unshift(describe(node));
    }
    return out.join(' > ');
  };
  let current = null;
  const move = (event) => {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || el === box || el === label) return;
    current = el;
    const rect = el.getBoundingClientRect();
    box.style.left = rect.left + 'px';
    box.style.top = rect.top + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
    label.textContent = describe(el) + '  ' + Math.round(rect.width) + ' x ' + Math.round(rect.height);
    label.style.left = rect.left + 'px';
    label.style.top = Math.max(0, rect.top - 24) + 'px';
  };
  const pick = (event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopPropagation();
    const el = current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    report('pick', {
      selector: cssPath(el),
      text: (el.innerText || el.textContent || '').trim().slice(0, 400),
      html: el.outerHTML.slice(0, 800),
      role: el.getAttribute('role') || '',
      name: el.getAttribute('aria-label') || el.getAttribute('title') || '',
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      url: location.href,
    });
    window.__agencInspect.stop();
  };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('click', pick, true);
  window.__agencInspect = {
    stop() {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', pick, true);
      box.remove();
      label.remove();
      delete window.__agencInspect;
    },
  };
})()`;

/** Draw on the page, then hand the marked-up shot to the chat. */
const ANNOTATE_SCRIPT = String.raw`(() => {
  if (window.__agencDraw) return;
  const canvas = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  const size = () => {
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    canvas.style.cssText = 'position:fixed;inset:0;z-index:2147483646;cursor:crosshair;width:' + innerWidth + 'px;height:' + innerHeight + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  };
  const ctx = canvas.getContext('2d');
  size();
  document.documentElement.append(canvas);

  const style = document.createElement('style');
  style.textContent = [
    '.agenc-bar{position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);',
    'display:flex;align-items:center;gap:4px;padding:6px;border-radius:14px;background:#1b1c20;',
    'box-shadow:0 10px 34px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.06);',
    "font:500 12.5px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#e8e8ea;}",
    '.agenc-bar button{display:grid;place-items:center;border:none;background:transparent;color:inherit;',
    'cursor:pointer;border-radius:9px;padding:0;transition:background 120ms ease}',
    '.agenc-bar .tool{width:30px;height:30px}',
    '.agenc-bar .tool:hover{background:rgba(255,255,255,.09)}',
    '.agenc-bar .tool.on{background:rgba(255,255,255,.16)}',
    '.agenc-bar .swatch{width:18px;height:18px;border-radius:50%;box-shadow:0 0 0 1px rgba(255,255,255,.25)}',
    '.agenc-bar .swatch.on{box-shadow:0 0 0 2px #fff}',
    '.agenc-bar .sep{width:1px;height:20px;margin:0 4px;background:rgba(255,255,255,.12)}',
    '.agenc-bar .text{height:30px;padding:0 12px;white-space:nowrap;border-radius:9px}',
    '.agenc-bar .text:hover{background:rgba(255,255,255,.09)}',
    '.agenc-bar .primary{background:#f3f3f5;color:#17171a;font-weight:600}',
    '.agenc-bar .primary:hover{background:#fff}',
  ].join('');
  document.documentElement.append(style);

  const bar = document.createElement('div');
  bar.className = 'agenc-bar';
  const state = { tool: 'pen', color: '#e5484d', drawing: false, x: 0, y: 0, snapshot: null };
  // The marked region: what "Add to chat" sends, rather than the whole page.
  let ink = null;
  const mark = (x, y) => {
    ink = ink === null
      ? { x1: x, y1: y, x2: x, y2: y }
      : { x1: Math.min(ink.x1, x), y1: Math.min(ink.y1, y), x2: Math.max(ink.x2, x), y2: Math.max(ink.y2, y) };
  };
  const ICONS = {
    pen: '<path d="M12.5 3.2 15.8 6.5 6.6 15.7 2.4 16.6l.9-4.2 9.2-9.2Z"/><path d="M11 4.7 14.3 8"/>',
    line: '<path d="M3.5 15.5 15.5 3.5"/>',
    rect: '<rect x="3.2" y="4.6" width="12.6" height="9.8" rx="1.6"/>',
    ellipse: '<ellipse cx="9.5" cy="9.5" rx="6.4" ry="5"/>',
    clear: '<path d="M4 5.5h11M7.8 5.5V4h3.4v1.5M6 5.5l.7 9.2h5.6L13 5.5"/>',
  };
  const svg = (name) =>
    '<svg viewBox="0 0 19 19" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
  const tool = (name, title) => {
    const b = document.createElement('button');
    b.className = 'tool' + (state.tool === name ? ' on' : '');
    b.title = title;
    b.innerHTML = svg(name);
    b.onclick = (e) => { e.preventDefault(); state.tool = name; render(); };
    return b;
  };
  const swatch = (color) => {
    const b = document.createElement('button');
    b.className = 'swatch' + (state.color === color ? ' on' : '');
    b.title = 'Colour';
    b.style.background = color;
    b.onclick = (e) => { e.preventDefault(); state.color = color; render(); };
    return b;
  };
  const action = (label, title, onClick, primary) => {
    const b = document.createElement('button');
    b.className = 'text' + (primary ? ' primary' : '');
    b.textContent = label;
    b.title = title;
    b.onclick = (e) => { if (!e.isTrusted) return; e.preventDefault(); onClick(); };
    return b;
  };
  const sep = () => {
    const d = document.createElement('span');
    d.className = 'sep';
    return d;
  };
  function render() {
    const clear = document.createElement('button');
    clear.className = 'tool';
    clear.title = 'Clear the drawing';
    clear.innerHTML = svg('clear');
    clear.onclick = (e) => {
      e.preventDefault();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ink = null;
    };
    bar.replaceChildren(
      tool('pen', 'Free hand'),
      tool('line', 'Line'),
      tool('rect', 'Rectangle'),
      tool('ellipse', 'Ellipse'),
      sep(),
      ...['#e5484d', '#4f8cff', '#22c55e', '#eab308'].map(swatch),
      sep(),
      clear,
      action('Close', 'Close the drawing overlay', () => window.__agencDraw.stop(), false),
      action('Add to chat', 'Send the marked region to the chat', () => {
        report('annotate', {
          region: ink,
          scrollX: window.scrollX,
          scrollY: window.scrollY,
        });
      }, true),
    );
  }
  render();
  document.documentElement.append(bar);

  const pos = (e) => ({ x: e.clientX, y: e.clientY });
  const down = (e) => {
    if (!e.isTrusted) return;
    const p = pos(e);
    mark(p.x, p.y);
    state.drawing = true;
    state.x = p.x;
    state.y = p.y;
    state.snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  };
  const move = (e) => {
    if (!state.drawing) return;
    const p = pos(e);
    mark(p.x, p.y);
    ctx.strokeStyle = state.color;
    ctx.lineWidth = 3;
    if (state.tool === 'pen') {
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      return;
    }
    if (state.snapshot) ctx.putImageData(state.snapshot, 0, 0);
    ctx.beginPath();
    if (state.tool === 'line') {
      ctx.moveTo(state.x, state.y);
      ctx.lineTo(p.x, p.y);
    } else if (state.tool === 'rect') {
      ctx.rect(state.x, state.y, p.x - state.x, p.y - state.y);
    } else {
      ctx.ellipse((state.x + p.x) / 2, (state.y + p.y) / 2, Math.abs(p.x - state.x) / 2, Math.abs(p.y - state.y) / 2, 0, 0, Math.PI * 2);
    }
    ctx.stroke();
  };
  const up = () => { state.drawing = false; state.snapshot = null; };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('resize', size);
  window.__agencDraw = {
    hideBar() { bar.style.display = 'none'; },
    showBar() { bar.style.display = 'flex'; },
    stop() {
      canvas.remove();
      bar.remove();
      style.remove();
      window.removeEventListener('pointerup', up);
      window.removeEventListener('resize', size);
      delete window.__agencDraw;
      report('closed');
    },
  };
})()`;



/** Collects interactive elements and tags them with stable ref ids. */
const SNAPSHOT_SCRIPT = `(() => {
  const map = new Map();
  const out = [];
  let index = 0;
  const SELECTOR = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="menuitem"],[contenteditable="true"],[onclick]';
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  };
  const label = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      return (el.getAttribute('placeholder') || el.getAttribute('name') || el.type || '').trim();
    }
    const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (text) return text.slice(0, 120);
    return (el.getAttribute('title') || el.getAttribute('alt') || '').trim();
  };
  const role = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'input') return 'input:' + (el.type || 'text');
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textarea';
    return tag;
  };
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (!visible(el)) continue;
    if (index >= 200) break;
    const ref = 'ref_' + ++index;
    map.set(ref, el);
    const entry = { ref, role: role(el), name: label(el) };
    const value = el.value;
    if (typeof value === 'string' && value.length > 0) entry.value = value.slice(0, 120);
    out.push(entry);
  }
  window.__agencRefs = map;
  return { url: location.href, title: document.title, elements: out };
})()`;

/** Resolve a ref (or CSS selector) to an element, scroll it into view. */
const RESOLVE_FN = `(target) => {
  const map = window.__agencRefs;
  let el = map ? map.get(target) : undefined;
  if (!el) { try { el = document.querySelector(target); } catch { el = undefined; } }
  if (!el || !el.isConnected) return null;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = el.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, viewportWidth: innerWidth, viewportHeight: innerHeight };
}`;

function browserAddress(url: string): string {
  try { return resolveTarget(url); }
  catch (error) { throw new BrowserPreDispatchError(`Invalid browser address: ${error instanceof Error ? error.message : String(error)}`); }
}

function browserKey(key: string): Record<string, unknown> {
  const parts = key === "+" ? [key] : key.split("+");
  const name = parts.pop()!;
  let modifiers = 0;
  for (const modifier of parts) {
    const mask = ownValue({ Alt: 1, Option: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Cmd: 4, Shift: 8,
      CommandOrControl: process.platform === "darwin" ? 4 : 2, CmdOrCtrl: process.platform === "darwin" ? 4 : 2 } as Record<string, number>, modifier);
    if (mask === undefined) throw new BrowserPreDispatchError(`Unsupported browser key modifier: ${modifier}`);
    modifiers |= mask;
  }
  const normalized = ownValue({ Return: "Enter", Esc: "Escape", Space: " ", Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight" } as Record<string, string>, name) ?? name;
  const namedCodes: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38,
    ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35, " ": 32 };
  const code = ownValue(namedCodes, normalized) ?? (/^F([1-9]|1\d|2[0-4])$/.test(normalized) ? 111 + Number(normalized.slice(1))
    : normalized.length === 1 ? normalized.toUpperCase().charCodeAt(0) : undefined);
  if (code === undefined) throw new BrowserPreDispatchError(`Unsupported browser key: ${key}`);
  const text = (modifiers & 7) === 0 ? normalized === "Enter" ? "\r" : normalized.length === 1 ? normalized : undefined : undefined;
  return { key: normalized, windowsVirtualKeyCode: code, modifiers, ...(text !== undefined ? { text } : {}) };
}

interface BrowserTab {
  readonly id: string;
  readonly view: WebContentsView;
  readonly owner: DesktopSurfaceOwner | null;
  readonly messages: string[];
  readonly downloads: string[];
  usedByAgent?: boolean;
  agentActions: number;
  pendingNavigations: number;
  /** The empty page of a new tab, while it loads. */
  home?: Promise<void>;
  agentGrace?: ReturnType<typeof setTimeout>;
  loadPaint?: ReturnType<typeof setTimeout>;
  stopHiddenPaint?: () => void;
}

interface TextViewFile {
  readonly path: string;
  readonly approvedPath: string;
}

interface TextViewHistory {
  readonly files: Map<string, TextViewFile>;
  requested: string | undefined;
}

interface BrowserOverlay {
  readonly contents: WebContents;
  readonly nonce: string;
  readonly mode: "inspect" | "annotate";
}

export interface BrowserTarget {
  readonly owner: DesktopSurfaceOwner;
  readonly tabId: string;
  readonly signal?: AbortSignal;
}

const BROWSER_CANCELLED = "Browser operation cancelled before the next action.";
const OWNER_REQUIRED = "A trusted Desktop session and attached window are required.";
const TAB_NOT_OWNED = "Browser tab is not owned by this Desktop session.";
const ONLY_HTTP = "Agent-owned browser tabs support only HTTP(S) pages. Use sandboxed file tools for local files.";

function checkBrowserCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(BROWSER_CANCELLED);
}

/** Settle as cancelled as soon as the signal aborts; the late result is dropped. */
function untilCancelled<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error(BROWSER_CANCELLED));
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}
export interface OwnedBrowserTab extends BrowserTabState {
  readonly ownerSessionId: string;
}

/**
 * What the address bar means by what was typed. An absolute path is a local
 * file: the agent writes files and the user picks them, and both land here.
 * A bare scheme like about:blank has to survive. Anything that cannot be a
 * hostname (no dot, or spaces) is a search, the way every address bar
 * behaves: "google" used to become https://google/ and simply fail.
 */
export function resolveTarget(url: string, platform = process.platform): string {
  const input = url.trim();
  if (platform === "win32") {
    const local = input.replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
    if (/^[a-z]:[\\/]/i.test(local)) return pathToFileURL(local, { windows: true }).href;
    if (/^[\\/]{2}/.test(input)) throw new Error("Choose a local file.");
  }
  if (input.startsWith("/")) return pathToFileURL(input).toString();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || /^(about|data|blob):/i.test(input)) {
    return input;
  }
  const host = input.split(/[/?#]/)[0] ?? "";
  // A server on this computer rarely speaks https.
  const here = /^(?:(?:[a-z0-9-]+\.)*localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?$/i.test(host);
  const looksLikeHost = !/\s/.test(input) && (here || host.includes(".") || /:\d+$/.test(host));
  if (looksLikeHost) return `${here ? "http" : "https"}://${input}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(input)}`;
}

/** Audited native UI authority never grants access to local/custom protocols. */
function ownedBrowserAddress(url: string): boolean {
  try { const parsed = new URL(url); return parsed.protocol === "https:" || parsed.protocol === "http:" || url === "about:blank"; }
  catch { return false; }
}

function ownedBrowserResource(url: string): boolean {
  try { return ["https:", "http:", "ws:", "wss:", "data:", "blob:", "about:"].includes(new URL(url).protocol); }
  catch { return false; }
}

/** Where a URL leads from a user tab. A link for another app is "external". */
type PageTarget = "web" | "blank" | "srcdoc" | "file" | "blob" | "external" | "internal";

function pageTarget(url: string): PageTarget {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return "internal"; }
  const scheme = parsed.protocol;
  if (scheme === "http:" || scheme === "https:") return "web";
  if (scheme === "about:") return parsed.pathname === "blank" ? "blank" : parsed.pathname === "srcdoc" ? "srcdoc" : "internal";
  if (scheme === "file:") return "file";
  if (scheme === "blob:") return "blob";
  return scheme === "mailto:" ? "external" : "internal";
}

/** The http(s) origin a URL belongs to. A blob belongs to the page that made it. */
function webOrigin(url: string | undefined): string | null {
  if (url === undefined) return null;
  try { const origin = new URL(url).origin; return /^https?:\/\//.test(origin) ? origin : null; }
  catch { return null; }
}

/** A blob the page made itself: its own content, under its own web origin. */
function ownBlob(url: string, page: string | undefined): boolean {
  const origin = webOrigin(url);
  return origin !== null && origin === webOrigin(page);
}

/**
 * Whether a page in a user tab, or a frame inside it, may go to `url`: a web page, the blank page, a
 * frame's srcdoc, a blob the page made, or a link for another app, which is never loaded (Chromium
 * hands it to the openExternal request, where the user decides). Never a local file, not even from a
 * local page, a data URL, Chromium's own pages or this app's schemes.
 */
function pageMayNavigate(url: string, initiator: string | undefined, mainFrame: boolean): boolean {
  switch (pageTarget(url)) {
    case "web": case "blank": case "external": return true;
    case "srcdoc": return !mainFrame;
    case "blob": return ownBlob(url, initiator);
    default: return false;
  }
}

/** A server redirect in a user tab leads to a web page, or toward another app through the question. */
function redirectAllowed(url: string): boolean {
  const target = pageTarget(url);
  return target === "web" || target === "external";
}

/**
 * Which local files a load the user asked for may open: any file (typed into the address bar or
 * picked with Open file), local pages only (a card in the transcript), or none.
 */
export type LocalFiles = "any" | "html" | "none";

/** A load the user asked for in a user tab: web pages, the blank page, and local files the user chose. */
function directLoadAllowed(address: string, localFiles: LocalFiles): boolean {
  switch (pageTarget(address)) {
    case "web": case "blank": return true;
    case "file": return localFiles === "any" || (localFiles === "html" && /\.x?html?$/i.test(new URL(address).pathname));
    default: return false;
  }
}

/** The URL of the frame that started a navigation, while Electron still has that frame. */
function initiatorUrl(event: { readonly initiator?: { readonly url: string } | null }): string | undefined {
  try { return event.initiator?.url ?? undefined; } catch { return undefined; }
}

/**
 * The web page on screen, when the request came from it: from its main frame, or from a frame of its
 * own site. A frame of another site, or a page that has since gone, is never shown as the page.
 */
function requestFromPage(contents: WebContents, requestingUrl: string): string | null {
  const page = contents.getURL();
  const origin = webOrigin(page);
  return origin !== null && webOrigin(requestingUrl) === origin ? page : null;
}

/**
 * The web page on screen, when every frame in it belongs to its own site, so that site is the only
 * thing that can have called window.open (Electron does not say which frame did).
 */
function pageAloneOnScreen(contents: WebContents): string | null {
  try {
    const page = contents.getURL();
    const origin = webOrigin(page);
    return origin !== null && contents.mainFrame.framesInSubtree.every(frame => frame.origin === origin) ? page : null;
  } catch { return null; }
}

/** The whole link, in lines short enough for any dialog. */
function wrapLink(link: string): string {
  return link.match(/.{1,64}/g)?.join("\n") ?? link;
}

/** Input that shows the user is using a page, the way Chrome counts a user activation. */
const USER_ACTIVATION = new Set(["mouseDown", "rawKeyDown", "keyDown", "gestureTap", "touchEnd"]);
/** How long a click or key press lets its page ask about another app: Chrome's user activation span. */
const USER_ACTIVATION_MS = 5_000;
/** The longest link the question shows in full; a longer one is refused. */
const MAX_EXTERNAL_LINK = 1024;

/** Request types a local document needs to show itself. It can still read its own folder's images through a canvas. */
const LOCAL_SUBRESOURCES = new Set(["image", "media", "font", "stylesheet", "script"]);

/**
 * With Electron's default fuses a file:// page may fetch, XHR or frame any local file and read it.
 * In user tabs a local document gets its own images, media, fonts, styles and scripts from its
 * folder (script files only as scripts). No fetch, XHR, frames or objects, and nothing outside the
 * folder, symlinks included. Top-level loads are decided by the loads the user asked for, not here.
 */
async function localFileRequestAllowed(details: { readonly url: string; readonly resourceType: string; readonly frame?: { readonly url: string } | null }): Promise<boolean> {
  if (!LOCAL_SUBRESOURCES.has(details.resourceType)) return false;
  let documentUrl: string | undefined;
  try { documentUrl = details.frame?.url; } catch { return false; }
  if (documentUrl === undefined || pageTarget(documentUrl) !== "file") return false;
  const requested = fileURLToPath(details.url);
  if (details.resourceType === "script" && !/\.[cm]?js$/i.test(requested)) return false;
  const [folder, file] = await Promise.all([realpath(dirname(fileURLToPath(documentUrl))), realpath(requested)]);
  const inside = relative(folder, file);
  return inside !== "" && inside.split(/[\\/]/)[0] !== ".." && !isAbsolute(inside);
}

const LOCAL_FILES_BY_USER = "Open local files by typing their path in the address bar or with Open file.";
const UNREADABLE_TEXT = "Could not read this file as text.";

/** A refused text preview must never fall through to a second, native file open. */
async function textToShowAt(address: string): Promise<{ readonly file: TextViewFile; readonly text: string } | null> {
  if (pageTarget(address) !== "file") return null;
  let path: string;
  try { path = fileURLToPath(address); } catch { return null; }
  if (!isTextToShow(path)) return null;
  // Keep both the address as typed and the selected location. The reader opens the original path
  // with O_NOFOLLOW, including on later visits.
  const approvedPath = await realpath(path).catch(() => null);
  if (approvedPath === null) throw new Error(UNREADABLE_TEXT);
  const text = await readTextToShow(path, approvedPath);
  if (text === null) throw new Error(UNREADABLE_TEXT);
  return { file: { path, approvedPath }, text };
}

/** How long a top-level local-file load the user asked for may take to reach the request layer. */
const USER_FILE_LOAD_MS = 10_000;

/** The local path a file: URL names, compared case-blind on Windows; null for any other URL. */
function localFilePath(url: string | undefined): string | null {
  if (url === undefined || pageTarget(url) !== "file") return null;
  try {
    const path = fileURLToPath(url);
    return process.platform === "win32" ? path.toLowerCase() : path;
  } catch { return null; }
}

export class BrowserPane {
  #window: BrowserWindow | null = null;
  #tabs: BrowserTab[] = [];
  #activeId: string | null = null;
  #nextTabId = 1;

  /** The tab the toolbar and every agent tool address. */
  get #view(): WebContentsView | null {
    return this.#tabs.find((tab) => tab.id === this.#activeId)?.view ?? null;
  }
  #bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  #visible = false;
  #windowVisible = false;
  /** Hidden because another surface owns the window, not because it closed. */
  #suspended = false;
  #coverRevision = 0;
  #onCover: (still: string | null) => void = () => {};
  #agentActions = 0;
  readonly #debuggerQueues = new WeakMap<WebContents, Promise<void>>();
  readonly #debuggerUsers = new WeakMap<WebContents, { count: number; attachedHere: boolean }>();
  readonly #partitionNames = new Set<string>();
  #onState: (state: BrowserState) => void = () => {};
  /** Where page downloads are saved; follows the active session's cwd. */
  readonly #saves = new BrowserDownloads();
  readonly #console: string[] = [];
  /** Origins seen in this pane, and whether the user has blocked them. */
  #sites = new Map<string, boolean>();
  /** Cookies and storage survive a restart, or die with the window. */
  #persistSession = true;
  /** Links clicked in the chat land here instead of the system browser. */
  #openLinksInPanel = false;
  #viewport: ViewportPreset = "responsive";
  #inspecting = false;
  #annotating = false;
  #overlay: BrowserOverlay | null = null;
  /** Bumped by every tab or panel request, so a screenshot never undoes a newer one. */
  #presentationRevision = 0;
  #screenshots: Promise<unknown> = Promise.resolve();
  /** The question about handing a link to another app is on screen. There is never more than one. */
  #externalAskOpen = false;
  /** When the user last clicked or pressed a key in each user tab. A question uses it up. */
  readonly #lastUserInput = new WeakMap<WebContents, number>();
  /**
   * User partitions whose local-file guard is set. Electron keeps one onBeforeRequest listener per
   * session, so it is set once per partition and never replaces a listener set after it.
   */
  readonly #guardedPartitions = new Set<string>();
  /**
   * Top-level local-file loads the user asked for in each tab, by its contents id: the address bar,
   * Open file, a transcript card, reload, back and forward. Each lets one request for that file
   * through, for a short time. A page can never start a top-level load of a local file itself.
   */
  readonly #userFileLoads = new Map<number, { readonly path: string; readonly until: number }[]>();
  /** Each user tab keeps the approved path for its own blank history entries. File bytes stay out of history. */
  readonly #textViews = new WeakMap<WebContents, TextViewHistory>();
  /** Element picks on their way to the chat, as text. */
  #onContext: (text: string) => void = () => {};
  /** Captured images on their way to the chat, as attachments. */
  #onImage: (path: string) => void = () => {};
  /**
   * On macOS a view put back on screen can need its page's layer shown again
   * (see #place).
   */
  readonly #mac: boolean;

  readonly #address?: ReturnType<typeof browserAddressFile>;

  constructor(options: { readonly platform?: NodeJS.Platform; readonly address?: ReturnType<typeof browserAddressFile> } = {}) {
    this.#address = options.address;
    this.#mac = (options.platform ?? process.platform) === "darwin";
  }

  attach(
    window: BrowserWindow,
    onState: (state: BrowserState) => void,
    onContext?: (text: string) => void,
    onImage?: (path: string) => void,
  ): void {
    this.#window = window;
    this.#windowVisible = false;
    this.#onState = onState;
    if (onContext !== undefined) this.#onContext = onContext;
    if (onImage !== undefined) this.#onImage = onImage;
  }

  setWindowVisible(visible: boolean): void {
    if (this.#windowVisible === visible) return;
    this.#windowVisible = visible;
    const active = this.#tabs.find(tab => tab.id === this.#activeId);
    if (active !== undefined) this.#syncHiddenPaint(active);
  }

  get openLinksInPanel(): boolean {
    return this.#openLinksInPanel;
  }

  setOpenLinksInPanel(open: boolean): void {
    this.#openLinksInPanel = open;
  }

  #originOf(url: string): string | null {
    try {
      const parsed = new URL(url);
      return parsed.protocol.startsWith("http") ? parsed.origin : null;
    } catch {
      return null;
    }
  }

  #rememberSite(url: string): void {
    const origin = this.#originOf(url);
    if (origin !== null && !this.#sites.has(origin)) {
      this.#sites.set(origin, false);
    }
  }

  #isBlocked(url: string): boolean {
    const origin = this.#originOf(url);
    return origin !== null && this.#sites.get(origin) === true;
  }

  /** Sites this pane has loaded, newest last, with their blocked state. */
  sites(): readonly { readonly origin: string; readonly blocked: boolean }[] {
    return [...this.#sites].map(([origin, blocked]) => ({ origin, blocked }));
  }

  setSiteBlocked(origin: string, blocked: boolean): void {
    this.#sites.set(origin, blocked);
    if (blocked && this.#isBlocked(this.state.url)) {
      void this.#view?.webContents.loadURL(HOME_URL).catch(() => {});
    }
  }

  forgetSites(): void {
    this.#sites.clear();
  }

  /** Keep downloads next to the work: <session cwd>/.agenc/downloads. */
  setDownloadDir(cwd: string): void {
    this.#saves.use(cwd);
  }

  get state(): BrowserState {
    const contents = this.#view?.webContents;
    return {
      visible: this.#visible,
      tabs: this.#tabs.map((tab) => ({
        id: tab.id,
        title: tab.view.webContents.getTitle(),
        url: this.#addressOf(tab.view.webContents),
        loading: tab.view.webContents.isLoading(),
      })),
      activeTabId: this.#activeId ?? "",
      viewport: this.#viewport,
      inspecting: this.#inspecting,
      annotating: this.#annotating,
      url: contents === undefined ? "" : this.#addressOf(contents),
      title: contents?.getTitle() ?? "",
      loading: contents?.isLoading() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      agentDriving: this.#agentActions > 0,
    };
  }

  #emit(): void {
    this.#onState(this.state);
  }

  /** What a tab's address bar reads: the page's URL, or the file a text view shows. */
  #addressOf(contents: WebContents): string {
    const url = contents.getURL();
    const file = this.#textViews.get(contents)?.files.get(url);
    return file === undefined ? url : pathToFileURL(file.path).toString();
  }

  /** A fragment still addresses the same document. Only Desktop may open a saved text visit. */
  #isTextViewDocument(contents: WebContents, address: string): boolean {
    const views = this.#textViews.get(contents);
    if (views === undefined) return false;
    const url = new URL(address);
    url.hash = "";
    return views.files.has(url.href);
  }

  /** Lazily create the active view; the page itself stays sandboxed. */
  #ensureView(): WebContentsView {
    return this.#view ?? this.#createTab();
  }

  #ownerTrusted(owner: DesktopSurfaceOwner): boolean {
    return Boolean(owner.sessionId) && owner.cwd.startsWith("/") && owner.windowId === this.#window?.id && !this.#window.isDestroyed();
  }

  #findOwnedTab(owner: DesktopSurfaceOwner, id: string): BrowserTab | undefined {
    return this.#tabs.find(entry => entry.id === id && entry.owner?.sessionId === owner.sessionId
      && entry.owner.windowId === owner.windowId && entry.owner.cwd === owner.cwd);
  }

  #validateOwner(owner: DesktopSurfaceOwner): void {
    if (!this.#ownerTrusted(owner)) throw new Error(OWNER_REQUIRED);
  }

  #ownedTab(owner: DesktopSurfaceOwner, id: string): BrowserTab {
    this.#validateOwner(owner);
    const tab = this.#findOwnedTab(owner, id);
    if (tab === undefined) throw new Error(TAB_NOT_OWNED);
    return tab;
  }

  #targetView(target?: BrowserTarget): WebContentsView {
    checkBrowserCancellation(target?.signal);
    return target === undefined ? this.#ensureView() : this.#ownedTab(target.owner, target.tabId).view;
  }

  /**
   * The first checks of an agent tool call, before anything is dispatched: the three refusals below
   * (cancelled already, owner not trusted, tab not owned) are known no-effects, which Core settles
   * instead of locking the session. Only these explicit refusals carry the brand; any other exception
   * keeps its type. The same conditions checked again later inside a call, after a load or before a
   * click, throw plain errors, so a tab closed mid-call never reads as "nothing happened".
   */
  #entryOwner(owner: DesktopSurfaceOwner, signal?: AbortSignal): void {
    if (signal?.aborted) throw new BrowserPreDispatchError(BROWSER_CANCELLED);
    if (!this.#ownerTrusted(owner)) throw new BrowserPreDispatchError(OWNER_REQUIRED);
  }

  #entryOwnedTab(owner: DesktopSurfaceOwner, id: string, signal?: AbortSignal): BrowserTab {
    this.#entryOwner(owner, signal);
    const tab = this.#findOwnedTab(owner, id);
    if (tab === undefined) throw new BrowserPreDispatchError(TAB_NOT_OWNED);
    return tab;
  }

  #entryView(target?: BrowserTarget): WebContentsView {
    if (target === undefined) return this.#ensureView();
    return this.#entryOwnedTab(target.owner, target.tabId, target.signal).view;
  }

  listTabs(owner: DesktopSurfaceOwner): OwnedBrowserTab[] {
    this.#validateOwner(owner);
    return this.#tabs.filter(tab => tab.owner?.sessionId === owner.sessionId
      && tab.owner.windowId === owner.windowId && tab.owner.cwd === owner.cwd).map(tab => ({
        id: tab.id, title: tab.view.webContents.getTitle(), url: tab.view.webContents.getURL(),
        loading: tab.view.webContents.isLoading(), ownerSessionId: owner.sessionId,
      }));
  }

  async openTab(owner: DesktopSurfaceOwner, url?: string, signal?: AbortSignal): Promise<OwnedBrowserTab> {
    // Everything that can refuse this request is checked before the tab exists, so a refusal is a
    // known no-effect and repeated refused attempts leave no blank tabs behind.
    this.#entryOwner(owner, signal);
    const address = url !== undefined && url.trim() ? browserAddress(url) : undefined;
    if (address !== undefined && !ownedBrowserAddress(address)) throw new BrowserPreDispatchError(ONLY_HTTP);
    if (address !== undefined && this.#isBlocked(address)) throw new BrowserPreDispatchError(`This site is blocked in the browser panel: ${address}`);
    const view = this.#createTab(owner);
    const id = this.#activeId!;
    this.setVisible(true);
    // Register the tab before navigation: failed loads remain inspectable/closable. The tab now
    // exists, so a later pre-navigation refusal acknowledges that creation instead of claiming no effect.
    if (address !== undefined) {
      try { await this.navigate(address, true, { owner, tabId: id, signal }); }
      catch (error) { throw error instanceof BrowserPreDispatchError ? new BrowserCompletedActionError(`Tab ${id} was created. Navigation was then refused before dispatch: ${error.message}`) : error; }
    } else {
      this.#beginAgentActivity(view)();
    }
    return this.listTabs(owner).find(tab => tab.id === id)!;
  }

  selectOwnedTab(owner: DesktopSurfaceOwner, id: string): void {
    const tab = this.#entryOwnedTab(owner, id);
    this.selectTab(id);
    this.setVisible(true);
    this.#beginAgentActivity(tab.view)();
  }

  closeOwnedTab(owner: DesktopSurfaceOwner, id: string): void {
    this.#entryOwnedTab(owner, id);
    this.closeTab(id);
  }

  #createTab(owner: DesktopSurfaceOwner | null = null, loadHome = true): WebContentsView {
    this.#presentationRevision += 1;
    this.#stopOverlay();
    // Authenticated sessions do not inherit another session's cookies/storage.
    const partitionName = owner === null ? this.#partitionName : `${this.#partitionName}-${createHash("sha256").update(`${owner.windowId}:${owner.sessionId}:${owner.cwd}`).digest("hex").slice(0, 24)}`;
    const partition = electronSession.fromPartition(partitionName);
    this.#partitionNames.add(partitionName);
    partition.setUserAgent(plainUserAgent());
    const messages: string[] = [];
    const downloads: string[] = [];
    partition.setPermissionRequestHandler((requester, permission, callback, details) => {
      if (owner === null && permission === "openExternal") {
        // Chromium asks this before it hands a link to another app. The user decides, each time, and
        // only for the page on screen: a frame of another site is refused rather than shown as the page.
        const externalURL = details !== undefined && "externalURL" in details ? details.externalURL ?? "" : "";
        const page = requestFromPage(requester, details?.requestingUrl ?? "");
        void (page === null ? Promise.resolve(null) : this.#confirmExternalOpen(requester, externalURL, page))
          .then(link => callback(link !== null), () => callback(false));
        return;
      }
      callback(owner === null && USER_TAB_PERMISSIONS.has(permission));
    });
    // A check cannot ask the user, so it never grants openExternal.
    partition.setPermissionCheckHandler((_contents, permission) =>
      owner === null && USER_TAB_PERMISSIONS.has(permission),
    );
    if (owner !== null) {
      partition.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !ownedBrowserResource(details.url) });
      });
    } else if (!this.#guardedPartitions.has(partitionName)) {
      this.#guardedPartitions.add(partitionName);
      partition.webRequest.onBeforeRequest({ urls: ["file:///*"] }, (details, callback) => {
        if (!details.url.startsWith("file:")) { callback({ cancel: false }); return; }
        if (details.resourceType === "mainFrame") {
          callback({ cancel: !this.#takeUserFileLoad(details.webContentsId, details.url) });
          return;
        }
        void localFileRequestAllowed(details).then(allowed => callback({ cancel: !allowed }), () => callback({ cancel: true }));
      });
    }
    const webPreferences: WebPreferences = {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // User and agent tabs both load remote content. Keep the same isolation
      // for their workers and child frames, independent of Electron defaults.
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      allowRunningInsecureContent: false,
      backgroundThrottling: true,
      webSecurity: true,
      session: partition,
    };
    // Let WebContentsView start hidden so a tab created behind a hidden
    // window has a real native background state to return to.
    const view = new WebContentsView({ webPreferences });
    // The page sits inside a rounded renderer frame; Chromium clips the native
    // surface to the same corners so the frame's corners stay visible.
    if (typeof view.setBorderRadius === "function") view.setBorderRadius(BROWSER_VIEW_CORNER_RADIUS);
    const contents = view.webContents;
    const id = owner === null ? `tab-${this.#nextTabId++}` : randomUUID();
    const tab: BrowserTab = {
      id, view, owner: owner === null ? null : { ...owner }, messages, downloads,
      agentActions: 0,
      pendingNavigations: 0,
    };
    contents.setWindowOpenHandler(({ url }) => {
      // Keep popups inside the pane instead of spawning windows. This load comes from the main
      // process, so Chromium's own checks on what a page may open do not apply: only web pages
      // (and, in a user tab, a blob the page made) load here. A link for another app goes through
      // the same question as any other; everything else is dropped.
      const target = pageTarget(url);
      const loads = owner !== null ? ownedBrowserAddress(url)
        : target === "web" || (target === "blob" && ownBlob(url, contents.getURL()));
      if (loads && !this.#isBlocked(url)) {
        void contents.loadURL(url).catch(() => {});
      } else if (owner === null && target === "external") {
        const page = pageAloneOnScreen(contents);
        if (page !== null) {
          void this.#confirmExternalOpen(contents, url, page)
            .then(link => link === null ? undefined : shell.openExternal(link)).catch(() => {});
        }
      }
      return { action: "deny" };
    });
    contents.on("did-start-loading", () => {
      clearTimeout(tab.loadPaint);
      tab.loadPaint = undefined;
      this.#syncHiddenPaint(tab);
      this.#emit();
    });
    contents.on("did-stop-loading", () => {
      clearTimeout(tab.loadPaint);
      if (this.#visible && tab.id === this.#activeId) {
        tab.loadPaint = setTimeout(() => {
          tab.loadPaint = undefined;
          this.#syncHiddenPaint(tab);
        }, LOAD_PAINT_MS).unref();
      } else {
        tab.loadPaint = undefined;
      }
      this.#syncHiddenPaint(tab);
      this.#emit();
    });
    contents.on("page-title-updated", () => this.#emit());
    // A blocked site must not load even when the page itself navigates,
    // which is the only way the rule holds for redirects and link clicks.
    contents.on("will-navigate", (event, url) => {
      const allowed = owner !== null ? ownedBrowserAddress(url)
        : pageMayNavigate(url, initiatorUrl(event), true) && !this.#isTextViewDocument(contents, url);
      if (this.#isBlocked(url) || !allowed) {
        event.preventDefault();
        return;
      }
      this.#rememberSite(url);
    });
    if (owner !== null) {
      contents.on("will-frame-navigate", event => {
        if (!ownedBrowserResource(event.url)) event.preventDefault();
      });
      contents.on("will-redirect", (event, url) => {
        if (!ownedBrowserAddress(url)) event.preventDefault();
      });
    } else {
      // Frames inside the page and server redirects follow the page's own rule.
      contents.on("will-frame-navigate", event => {
        if (!event.isMainFrame && (!pageMayNavigate(event.url, initiatorUrl(event), false)
          || this.#isTextViewDocument(contents, event.url))) event.preventDefault();
      });
      contents.on("will-redirect", (event, url) => {
        if (!redirectAllowed(url) || (event.isMainFrame && this.#isBlocked(url))) event.preventDefault();
      });
      // Only a click or key press in this tab lets its page ask about another app.
      contents.on("input-event", (_event, input) => {
        if (USER_ACTIVATION.has(input.type)) this.#lastUserInput.set(contents, Date.now());
      });
    }
    contents.on("did-navigate", (_event, url) => {
      this.#syncHiddenPaint(tab);
      // Only Back or Forward in this tab requests a reread. An ordinary page navigation grants none.
      const views = this.#textViews.get(contents);
      if (views?.requested !== undefined) {
        const requested = views.requested;
        views.requested = undefined;
        if (url === requested) this.#refreshTextView(contents);
      }
      if (this.#overlay?.contents === contents) this.#overlay = { ...this.#overlay, nonce: randomUUID() };
      this.#console.length = 0;
      messages.length = 0;
      this.#rememberSite(url);
      this.#rememberAddress(tab);
      this.#emit();
    });
    contents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
      if (isMainFrame) this.#rememberAddress(tab);
      this.#emit();
    });
    // A load wipes the injected overlays, so an armed mode has to be put
    // back or the picker silently stops picking after the first click-through.
    contents.on("did-finish-load", () => {
      const overlay = this.#overlay;
      if (overlay?.contents === contents && this.#activeOverlay(overlay)) this.#installOverlay(overlay);
    });
    // The audited agent browser is a UI surface, not a filesystem escape.
    // Downloads from owned tabs must go through Core's sandboxed file tools.
    // User-created tabs retain the existing download behavior.
    const downloadHandler: Parameters<typeof partition.on>[1] = (_event: unknown, item: Electron.DownloadItem, source: Electron.WebContents) => {
      if (source !== contents) return;
      if (owner !== null) { item.cancel(); return; }
      // A local file is already on this machine: downloading one only copies it, possibly next to a
      // page that can load it. The user opens local files; pages never fetch them as downloads.
      if (item.getURLChain().some(url => pageTarget(url) === "file")) { item.cancel(); return; }
      const target = this.#saves.pathFor(item.getFilename());
      if (target === null) { item.cancel(); return; }
      item.setSavePath(target);
      item.once("done", (_doneEvent, state) => {
        this.#saves.done(target);
        if (state === "completed") { this.#downloads.push(target); downloads.push(target); }
      });
    };
    partition.on("will-download", downloadHandler);
    contents.once("destroyed", () => {
      partition.removeListener("will-download", downloadHandler);
      this.#userFileLoads.delete(contents.id);
      clearTimeout(tab.agentGrace);
      clearTimeout(tab.loadPaint);
      tab.stopHiddenPaint?.();
    });
    contents.on("console-message", (_event, level, message, line, source) => {
      if (message.startsWith("__agenc_")) {
        // Webpages, including browser_evaluate, have no composer/file capability.
        if (owner === null) this.#handlePageMessage(contents, message);
        return;
      }
      this.#console.push(`[${level}] ${message} (${source}:${line})`);
      if (this.#console.length > 200) this.#console.shift();
      messages.push(`[${level}] ${message} (${source}:${line})`);
      if (messages.length > 200) messages.shift();
    });
    this.#tabs.push(tab);
    this.#activeId = id;
    // Agent-first usage: the renderer has not measured the frame yet, so
    // start from the window's right half. A zero-size view would render
    // and capture nothing.
    if (this.#bounds.width === 0 || this.#bounds.height === 0) {
      const [width, height] = this.#window?.getContentSize() ?? [1280, 800];
      this.#bounds = {
        x: Math.round(width / 2),
        y: 60,
        width: Math.round(width / 2) - 12,
        height: height - 72,
      };
    }
    this.#layoutTabs(view);
    if (loadHome) {
      tab.home = contents.loadURL(HOME_URL).catch(() => {});
      void tab.home.then(() => { tab.home = undefined; });
    }
    return view;
  }

  /**
   * The page on screen in a user tab wants to open an email link. The user decides each time, in a dialog that names the page, the scheme, the app
   * and the whole link. Nothing is asked unless the user clicked or pressed a key in that tab in the
   * last five seconds, and each question uses that input up, so a page can neither ask on its own
   * nor loop the question. Nothing is asked for a tab the user cannot see, while another question is
   * open, for a scheme no app handles or that must stay local, or for a link too long to show.
   * `page` is the page the request was attributed to. Resolves to the link to open, or null.
   */
  async #confirmExternalOpen(contents: WebContents, url: string, page: string): Promise<string | null> {
    const tab = this.#tabs.find(entry => entry.view.webContents === contents);
    const window = this.#window;
    if (tab === undefined || tab.owner !== null || tab.id !== this.#activeId || !this.#onScreen) return null;
    if (window === null || window.isDestroyed() || this.#externalAskOpen) return null;
    const input = this.#lastUserInput.get(contents);
    if (input === undefined || Date.now() - input > USER_ACTIVATION_MS) return null;
    if (pageTarget(url) !== "external") return null;
    const link = new URL(url).href;
    if (link.length > MAX_EXTERNAL_LINK) return null;
    let handler = "";
    try { handler = app.getApplicationNameForProtocol(link); } catch { handler = ""; }
    // macOS names the bundle ("Mail.app"), Linux the desktop entry ("code.desktop").
    const name = handler.trim().replace(/\.(app|desktop)$/i, "");
    if (name.length === 0) return null;
    this.#lastUserInput.delete(contents);
    this.#externalAskOpen = true;
    try {
      const buttons = ["Cancel", "Open"];
      const { response } = await dialog.showMessageBox(window, {
        type: "question", buttons, defaultId: 0, cancelId: 0, noLink: true,
        message: `Open ${name}?`,
        detail: `${new URL(page).host} wants to open a ${new URL(link).protocol} link in ${name}.\n\n${wrapLink(link)}`,
      });
      return buttons[response] === "Open" ? link : null;
    } catch {
      return null;
    } finally {
      this.#externalAskOpen = false;
    }
  }

  setBounds(bounds: Rectangle): void {
    this.#bounds = bounds;
    if (this.#onScreen) this.#layoutTabs();
  }

  /** Open AND not covered by another full-window view such as settings. */
  get #onScreen(): boolean {
    return this.#visible && !this.#suspended;
  }

  #applyVisibility(): void {
    if (this.#onScreen && this.#view === null) this.#createTab();
    else this.#layoutTabs();
  }

  #syncHiddenPaint(tab: BrowserTab): void {
    const contents = tab.view.webContents;
    if (contents.isDestroyed()) return;
    const working = tab.agentActions > 0 || tab.agentGrace !== undefined ||
      tab.pendingNavigations > 0 || contents.isLoading() || tab.loadPaint !== undefined;
    const hidden = !this.#windowVisible || this.#suspended;
    if (this.#visible && tab.id === this.#activeId && working && hidden && contents.getURL() !== "") {
      this.#startHiddenPaint(tab, contents);
    } else {
      tab.stopHiddenPaint?.();
    }
  }

  #startHiddenPaint(tab: BrowserTab, contents: WebContents): void {
    if (tab.stopHiddenPaint !== undefined) return;
    // Chromium's focus emulation gives the hidden renderer and compositor a
    // visible capture without raising the window. Releasing it restores
    // normal background scheduling without a stale visibility override.
    let release: () => void;
    try { release = this.#retainDebugger(contents); }
    catch { return; }
    const stop = (): void => {
      tab.stopHiddenPaint = undefined;
      if (contents.isDestroyed()) {
        release();
        return;
      }
      void this.#inputCommand(contents, "Emulation.setFocusEmulationEnabled", { enabled: false })
        .finally(release).catch(() => {});
    };
    tab.stopHiddenPaint = stop;
    void this.#inputCommand(contents, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {
      if (tab.stopHiddenPaint === stop) stop();
    });
  }

  /** Give inactive tabs a native hidden state as well as zero bounds. */
  #layoutTabs(newView?: WebContentsView): void {
    const hidden = { x: 0, y: 0, width: 0, height: 0 };
    const window = this.#window;
    for (const tab of this.#tabs) {
      const { view } = tab;
      if (view.webContents.isDestroyed()) continue;
      const active = tab.id === this.#activeId && this.#onScreen;
      this.#syncHiddenPaint(tab);
      view.setVisible(active);
      if (window !== null && !window.isDestroyed()) {
        const attached = window.contentView.children.includes(view);
        if (this.#visible && !attached) window.contentView.addChildView(view);
        if (!this.#visible && attached) window.contentView.removeChildView(view);
      }
      const bounds = active ? this.#viewportBounds() : hidden;
      if (view === newView) view.setBounds(bounds);
      else this.#place(view, bounds);
    }
  }

  /**
   * A view with nothing inside the window (zero size) is hidden. On macOS
   * Chromium then hides the page's own layer, and puts it back only when it
   * finds the window in front. A view that comes back while the window is
   * behind other windows is marked occluded instead, and with
   * background throttling off that path never shows the layer again: the page
   * runs on and keeps its scroll, but the panel stays solid black until the
   * window comes to the front, whatever is resized or repainted. A capture
   * counts as someone looking, so a short one as the view returns shows the
   * layer again, and `stayHidden` leaves the page's own visibility alone. With
   * the window in front Chromium has shown it already and the capture changes
   * nothing.
   */
  #place(view: WebContentsView, bounds: Rectangle): void {
    const wasShown = this.#shows(view.getBounds());
    view.setBounds(bounds);
    if (!this.#mac || wasShown || !this.#shows(bounds)) return;
    const contents = view.webContents;
    if (contents.isDestroyed()) return;
    void contents.capturePage(undefined, { stayHidden: true }).catch(() => {});
  }

  /** Whether a view at these bounds has any of itself inside the window. */
  #shows(rect: Rectangle): boolean {
    if (rect.width <= 0 || rect.height <= 0) return false;
    const window = this.#window;
    const [width, height] = window !== null && !window.isDestroyed() ? window.getContentSize() : [Infinity, Infinity];
    return rect.x < width && rect.y < height && rect.x + rect.width > 0 && rect.y + rect.height > 0;
  }

  #viewportBounds(): Rectangle {
    const preset = VIEWPORTS[this.#viewport];
    if (preset === null) return this.#bounds;
    const width = Math.min(preset.width, this.#bounds.width);
    const height = Math.min(preset.height, this.#bounds.height);
    return {
      x: this.#bounds.x + Math.round((this.#bounds.width - width) / 2),
      y: this.#bounds.y,
      width,
      height,
    };
  }

  #rememberAddress(tab: BrowserTab): void {
    if (!this.#address || !this.#persistSession || !this.#onScreen || tab.id !== this.#activeId
      || tab.owner !== null || tab.usedByAgent) return;
    const url = tab.view.webContents.getURL();
    if (url && url !== HOME_URL) this.#address.write(url);
  }

  setVisible(visible: boolean, fromToolbar = false): void {
    // Links, files and agent tools also show the pane. Never race those
    // navigations, and never replace tabs already open in this window.
    const restore = visible && fromToolbar && !this.#visible && !this.#tabs.length && this.#persistSession
      ? this.#address?.read() : undefined;
    this.#presentationRevision += 1;
    this.#visible = visible;
    this.#applyVisibility();
    if (restore) void this.navigate(restore).catch(() => {});
    this.#emit();
  }

  /**
   * A native view sits ON TOP of the renderer, so it keeps floating over
   * whatever replaces the chat (settings, onboarding). Suspending hides it
   * without forgetting that it was open, so leaving that surface brings it
   * back exactly as it was.
   */
  setSuspended(suspended: boolean): void {
    if (this.#suspended === suspended) return;
    const view = this.#onScreen ? this.#view : null;
    this.#suspended = suspended;
    this.#coverRevision += 1;
    if (!suspended) {
      this.#applyVisibility();
      this.#onCover(null);
      return;
    }
    if (view === null) {
      this.#applyVisibility();
      return;
    }
    // The renderer paints a still of the page in its place, so a card that
    // covers the panel never shows an empty hole. The page itself keeps its
    // scroll, form state and session at zero size.
    const revision = this.#coverRevision;
    void withTimeout(Promise.resolve().then(() => view.webContents.capturePage()), 400)
      .then((image) => image.isEmpty() ? null : `data:image/jpeg;base64,${image.toJPEG(82).toString("base64")}`)
      .catch(() => null)
      .then((still) => {
        if (revision !== this.#coverRevision) return;
        if (still !== null) this.#onCover(still);
        this.#applyVisibility();
      });
  }

  /** A still of the covered page, or null when the page is back. */
  onCover(listener: (still: string | null) => void): void {
    this.#onCover = listener;
  }

  /** Agent tools open the pane so the user can watch the work. */
  async #withAgent<T>(view: WebContentsView, action: () => Promise<T>, target?: BrowserTarget): Promise<T> {
    checkBrowserCancellation(target?.signal);
    if (target !== undefined) this.selectTab(target.tabId);
    const finish = this.#beginAgentActivity(view);
    this.#agentActions += 1;
    let completed = false;
    try {
      if (!this.#visible) this.setVisible(true);
      this.#emit();
      checkBrowserCancellation(target?.signal);
      const result = await action();
      completed = true;
      return result;
    } finally {
      this.#agentActions -= 1;
      finish();
      try { this.#emit(); }
      catch (error) {
        if (completed) throw new BrowserCompletedActionError(`The browser action completed. Reporting its presentation state failed: ${error instanceof Error ? error.message : String(error)}`);
        // Do not replace an action's ambiguous failure with a cleanup failure.
      }
    }
  }

  /** Track each call on its own tab, even when the user changes tabs during it. */
  #beginAgentActivity(view: WebContentsView): () => void {
    const tab = this.#tabs.find(entry => entry.view === view)!;
    clearTimeout(tab.agentGrace);
    tab.agentGrace = undefined;
    // Untargeted calls can also drive an unowned tab. Later redirects and
    // history changes still belong to that page after agentDriving ends.
    tab.usedByAgent = true;
    tab.agentActions += 1;
    this.#syncHiddenPaint(tab);
    return () => {
      tab.agentActions -= 1;
      if (tab.agentActions > 0 || !this.#tabs.includes(tab)) return;
      tab.agentGrace = setTimeout(() => {
        tab.agentGrace = undefined;
        this.#syncHiddenPaint(tab);
      }, AGENT_BROWSER_GRACE_MS).unref();
    };
  }

  /** Keep an active tab awake during an operation without changing the selection. */
  async #withAgentActivity<T>(view: WebContentsView, action: () => Promise<T>): Promise<T> {
    const finish = this.#beginAgentActivity(view);
    try { return await action(); }
    finally { finish(); }
  }

  /**
   * Load an address in a tab. The agent, in its own tabs or through an untargeted call, reaches web
   * pages only. A load the user asked for in a user tab reaches web pages, the blank page and the
   * local files `localFiles` allows; never a data URL, Chromium's own pages or this app's schemes.
   * With `textView` the pane displays supported text files that Chromium would download.
   */
  async navigate(url: string, byAgent = false, target?: BrowserTarget, localFiles: LocalFiles = "none", textView = false): Promise<PageSnapshot> {
    const view = this.#entryView(target);
    const tab = this.#tabs.find(entry => entry.view === view)!;
    const tabId = tab.id;
    const address = browserAddress(url);
    if (tab.owner !== null || byAgent) {
      if (!ownedBrowserAddress(address)) throw new BrowserPreDispatchError(ONLY_HTTP);
    } else if (!directLoadAllowed(address, localFiles) || this.#isTextViewDocument(view.webContents, address)) {
      throw new BrowserPreDispatchError(pageTarget(address) === "file" ? LOCAL_FILES_BY_USER
        : `The browser panel does not open this address: ${address.slice(0, 120)}`);
    }
    if (this.#isBlocked(address)) {
      throw new BrowserPreDispatchError(`This site is blocked in the browser panel: ${address}`);
    }
    const load = async (): Promise<PageSnapshot> => {
      const user = tab.owner === null && !byAgent;
      // An address that arrives while a new tab still loads its empty page can get lost: the tab stays empty, and Electron
      // keeps a frame that is gone. So the empty page comes first. It takes a few hundredths of a second.
      if (tab.home !== undefined) await Promise.race([tab.home, delay(2_000)]);
      // Only a path the person typed or picked can use the text view in this tab.
      const shown = user && localFiles === "any" && textView ? await textToShowAt(address) : null;
      if (shown !== null) {
        await this.#loadTextView(view.webContents, shown.file, shown.text);
      } else {
        if (user) this.#allowUserFileLoad(view.webContents, address);
        // Synchronous exceptions and later snapshot errors are not navigation receipts.
        const navigation = view.webContents.loadURL(address);
        try { await navigation; }
        catch (error) {
          if (isElectronNavigationFailure(error)) {
            throw new DesktopNavigationError(tabId, view.webContents.getURL(), address, error.errno, error.code, error);
          }
          throw error;
        }
      }
      // The load happened: read the page directly, without the entry checks, so a tab closed
      // meanwhile is a plain error and never a no-effect receipt.
      try { return await this.#snapshotOf(view.webContents); }
      catch (error) { throw new BrowserCompletedActionError(`The navigation completed. Reading its snapshot failed: ${error instanceof Error ? error.message : String(error)}`); }
    };
    const run = async (): Promise<PageSnapshot> => {
      tab.pendingNavigations += 1;
      try {
        this.#syncHiddenPaint(tab);
        return await load();
      } finally {
        tab.pendingNavigations -= 1;
        if (this.#tabs.includes(tab)) this.#syncHiddenPaint(tab);
      }
    };
    return byAgent || target !== undefined ? this.#withAgent(view, run, target) : run();
  }

  async goBack(target?: BrowserTarget, byAgent = target !== undefined): Promise<void> {
    this.#goHistory(-1, target, byAgent);
  }

  async goForward(target?: BrowserTarget, byAgent = target !== undefined): Promise<void> {
    this.#goHistory(1, target, byAgent);
  }

  #goHistory(offset: -1 | 1, target: BrowserTarget | undefined, byAgent: boolean): void {
    const view = this.#entryView(target);
    const contents = view.webContents;
    const history = contents.navigationHistory;
    if (offset === -1 ? !history.canGoBack() : !history.canGoForward()) return;
    const finish = byAgent ? this.#beginAgentActivity(view) : undefined;
    try {
      this.#prepareHistoryLoad(contents, history.getEntryAtIndex(history.getActiveIndex() + offset)?.url);
      if (offset === -1) history.goBack();
      else history.goForward();
    } finally { finish?.(); }
  }

  #prepareHistoryLoad(contents: WebContents, url: string | undefined): void {
    const views = this.#textViews.get(contents);
    if (views !== undefined) views.requested = url;
    this.#allowUserFileLoad(contents, url);
  }

  reload(target?: BrowserTarget): void {
    const view = this.#entryView(target);
    const contents = view.webContents;
    if (this.#refreshTextView(contents)) return;
    const finish = target === undefined ? undefined : this.#beginAgentActivity(view);
    try {
      this.#allowUserFileLoad(contents, contents.getURL());
      contents.reload();
    } finally { finish?.(); }
  }

  #refreshTextView(contents: WebContents): boolean {
    const url = contents.getURL();
    const file = this.#textViews.get(contents)?.files.get(url);
    if (file === undefined) return false;
    void readTextToShow(file.path, file.approvedPath)
      .then(text => this.#putText(contents, url, file.path, text ?? UNREADABLE_TEXT)).catch(() => {});
    return true;
  }

  /**
   * Open a checked file from the chat as plain text in a new user tab.
   * Return false if the file cannot be shown.
   */
  async showTextFile(path: string): Promise<boolean> {
    const text = await readTextToShow(path);
    if (text === null) return false;
    const contents = this.#createTab(null, false).webContents;
    this.#emit();
    return this.#loadTextView(contents, { path, approvedPath: path }, text).catch(() => false);
  }

  async #loadTextView(contents: WebContents, file: TextViewFile, text: string): Promise<boolean> {
    // Chromium replaces a repeated about:blank visit. A fresh query gives each file its own document
    // and history entry, even when two files are opened in succession.
    const url = TEXT_VIEW_PREFIX + randomUUID();
    const views = this.#textViews.get(contents) ?? { files: new Map<string, TextViewFile>(), requested: undefined };
    const retained = new Set(contents.navigationHistory.getAllEntries().map(entry => entry.url));
    for (const previous of views.files.keys()) if (!retained.has(previous)) views.files.delete(previous);
    views.files.set(url, file);
    this.#textViews.set(contents, views);
    await contents.loadURL(url);
    return this.#putText(contents, url, file.path, text);
  }

  async #putText(contents: WebContents, url: string, path: string, text: string): Promise<boolean> {
    if (contents.isDestroyed() || contents.getURL() !== url) return false;
    const shown = await contents.executeJavaScriptInIsolatedWorld(TEXT_VIEW_WORLD, [
      { code: textViewScript(url, basename(path), text) },
    ]).catch(() => false);
    this.#emit();
    return shown === true;
  }

  /** Let one top-level request for this local file through in this tab. Other URLs need nothing. */
  #allowUserFileLoad(contents: WebContents, url: string | undefined): void {
    const path = localFilePath(url);
    if (path === null) return;
    const now = Date.now();
    const loads = (this.#userFileLoads.get(contents.id) ?? []).filter(load => load.until > now);
    loads.push({ path, until: now + USER_FILE_LOAD_MS });
    this.#userFileLoads.set(contents.id, loads);
  }

  /** Whether a top-level local-file request is one the user asked for. It uses that load up. */
  #takeUserFileLoad(contentsId: number | undefined, url: string): boolean {
    const path = localFilePath(url);
    const loads = contentsId === undefined ? undefined : this.#userFileLoads.get(contentsId);
    if (path === null || loads === undefined || contentsId === undefined) return false;
    const now = Date.now();
    const index = loads.findIndex(load => load.until > now && load.path === path);
    const rest = loads.filter((load, at) => at !== index && load.until > now);
    if (rest.length > 0) this.#userFileLoads.set(contentsId, rest);
    else this.#userFileLoads.delete(contentsId);
    return index !== -1;
  }

  async snapshot(target?: BrowserTarget): Promise<PageSnapshot> {
    const view = this.#entryView(target);
    return this.#withAgentActivity(view, () => this.#snapshotOf(view.webContents));
  }

  async #snapshotOf(contents: WebContents): Promise<PageSnapshot> {
    return this.#inPage<PageSnapshot>(contents, SNAPSHOT_SCRIPT);
  }

  /**
   * Run a script of this pane in the page. For a moment after a load Electron can still hold the frame the page has just
   * left, and refuses before anything runs (0.1.39 on a slow computer). The frame in its place answers a moment later.
   */
  async #inPage<T>(contents: WebContents, script: string): Promise<T> {
    for (let left = 20; ; left -= 1) {
      try { return (await contents.executeJavaScript(script, true)) as T; }
      catch (error) {
        if (left === 0 || contents.isDestroyed() || !(error instanceof Error && error.message.includes(FRAME_LEFT))) throw error;
        await delay(50);
      }
    }
  }

  async readText(maxChars = 8000, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    const text = await this.#withAgentActivity(view, () => this.#inPage<string>(view.webContents,
      `(() => {
        const main = document.querySelector('main,article') || document.body;
        return (main.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim();
      })()`));
    return text.slice(0, maxChars);
  }

  async click(ref: string, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    const contents = view.webContents;
    return this.#withAgent(view, () => this.#withDebugger(contents, async () => {
      await this.#inputCommand(contents, "Page.bringToFront", {}, target?.signal);
      const point = await this.#resolveInputPoint(contents, ref, target?.signal);
      if (point === null) return `no element for ${ref}`;
      await this.#clickPoint(contents, point, target?.signal);
      await delay(350);
      return `clicked ${ref}`;
    }, target?.signal), target);
  }

  async type(ref: string | null, text: string, submit: boolean, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    const contents = view.webContents;
    return this.#withAgent(view, () => this.#withDebugger(contents, async () => {
      await this.#inputCommand(contents, "Page.bringToFront", {}, target?.signal);
      if (ref !== null) {
        const point = await this.#resolveInputPoint(contents, ref, target?.signal);
        if (point === null) return `no element for ${ref}`;
        await this.#clickPoint(contents, point, target?.signal);
      }
      if (text.length > 0) await this.#inputCommand(contents, "Input.insertText", { text }, target?.signal);
      if (submit) {
        await this.#sendKey(contents, browserKey("Enter"), target?.signal);
        await delay(500);
      }
      return `typed ${text.length} chars`;
    }, target?.signal), target);
  }

  async pressKey(key: string, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    const contents = view.webContents;
    const parameters = browserKey(key);
    return this.#withAgent(view, () => this.#withDebugger(contents, async () => {
      await this.#inputCommand(contents, "Page.bringToFront", {}, target?.signal);
      await this.#sendKey(contents, parameters, target?.signal);
      await delay(200);
      return `pressed ${key}`;
    }, target?.signal), target);
  }

  /** Native input in this tab's CSS coordinates, independent of window focus. */
  async #inputCommand(contents: WebContents, command: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    checkBrowserCancellation(signal);
    await withTimeout(contents.debugger.sendCommand(command, params), 8000);
  }

  async #resolveInputPoint(contents: WebContents, ref: string, signal?: AbortSignal): Promise<{ x: number; y: number } | null> {
    // A selected native view receives its new viewport asynchronously. Read
    // until its geometry settles; rAF can stop entirely in an occluded window.
    let previous: string | undefined;
    const deadline = Date.now() + 8000;
    const view = this.#tabs.find(tab => tab.view.webContents === contents)?.view;
    if (view === undefined) throw new Error("Browser tab is no longer available.");
    for (let attempt = 0; attempt < 40; attempt += 1) {
      checkBrowserCancellation(signal);
      const point = await withTimeout(this.#inPage<{ x: number; y: number; viewportWidth: number; viewportHeight: number } | null>(
        contents, `(${RESOLVE_FN})(${JSON.stringify(ref)})`), Math.max(1, deadline - Date.now()));
      checkBrowserCancellation(signal);
      if (point === null) return null;
      const bounds = view.getBounds();
      const zoom = contents.getZoomFactor();
      const ready = bounds.width > 0 && bounds.height > 0 && Math.abs(point.viewportWidth - bounds.width / zoom) <= 1
        && Math.abs(point.viewportHeight - bounds.height / zoom) <= 1
        && point.x >= 0 && point.x < point.viewportWidth && point.y >= 0 && point.y < point.viewportHeight;
      const geometry = JSON.stringify(point);
      if (ready && geometry === previous) return { x: point.x, y: point.y };
      previous = ready ? geometry : undefined;
      if (Date.now() >= deadline) break;
      await delay(50);
    }
    throw new BrowserCompletedActionError("The page was brought forward and reference-resolution scripts ran, including scrolling the element into view. Browser layout is still changing. No click was dispatched; wait for the page to settle.");
  }

  async #clickPoint(contents: WebContents, point: { x: number; y: number }, signal?: AbortSignal): Promise<void> {
    await this.#inputCommand(contents, "Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, signal);
    await this.#inputCommand(contents, "Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1 }, signal);
    // Once a press was dispatched, always release it; cancellation must not leave a held button.
    await this.#inputCommand(contents, "Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1 });
  }

  async #sendKey(contents: WebContents, parameters: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.#inputCommand(contents, "Input.dispatchKeyEvent", { type: parameters.text === undefined ? "rawKeyDown" : "keyDown", ...parameters }, signal);
    const { text: _text, ...release } = parameters;
    await this.#inputCommand(contents, "Input.dispatchKeyEvent", { type: "keyUp", ...release });
  }

  /** Share the connection between input, screenshots, and a hidden tab's paint. */
  #retainDebugger(contents: WebContents): () => void {
    let users = this.#debuggerUsers.get(contents);
    if (users === undefined) {
      const attachedHere = !contents.debugger.isAttached();
      if (attachedHere) contents.debugger.attach("1.3");
      users = { count: 0, attachedHere };
      this.#debuggerUsers.set(contents, users);
    }
    const connection = users;
    connection.count += 1;
    return () => {
      connection.count -= 1;
      if (connection.count !== 0) return;
      this.#debuggerUsers.delete(contents);
      if (connection.attachedHere && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
    };
  }

  /** Keep complete input/capture transactions together. */
  #withDebugger<T>(contents: WebContents, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.#debuggerQueues.get(contents) ?? Promise.resolve();
    const operation = previous.then(async () => {
      checkBrowserCancellation(signal);
      const release = this.#retainDebugger(contents);
      let completed = false;
      try {
        const result = await action();
        completed = true;
        return result;
      } finally {
        try { release(); }
        catch (error) {
          if (completed) throw new BrowserCompletedActionError(`The browser action completed. Detaching the debugger failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
    const settled = operation.then(() => {}, () => {});
    this.#debuggerQueues.set(contents, settled);
    void settled.then(() => {
      if (this.#debuggerQueues.get(contents) === settled) this.#debuggerQueues.delete(contents);
    });
    return operation;
  }

  /**
   * Run JavaScript in the page and return its JSON result. This is the
   * escape hatch that makes the agent's control complete: read anything
   * the DOM exposes, drive widgets no ref can express, extract structured
   * data in one call instead of a dozen snapshots.
   */
  async evaluate(expression: string, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    return this.#withAgentActivity(view, () => evaluateBrowserExpression(view.webContents, expression));
  }

  /** Wait until text appears, a selector matches, or the page settles. */
  async waitFor(
    options: { readonly text?: string; readonly selector?: string; readonly timeoutMs?: number },
    target?: BrowserTarget,
  ): Promise<string> {
    const view = this.#entryView(target);
    return this.#withAgentActivity(view, () => this.#waitForPage(view.webContents, options, target?.signal));
  }

  async #waitForPage(
    contents: WebContents,
    options: { readonly text?: string; readonly selector?: string; readonly timeoutMs?: number },
    signal?: AbortSignal,
  ): Promise<string> {
    const deadline = Date.now() + Math.min(options.timeoutMs ?? 15_000, 60_000);
    while (Date.now() < deadline) {
      checkBrowserCancellation(signal);
      if (options.text === undefined && options.selector === undefined) {
        if (!contents.isLoading()) return "page settled";
      } else {
        const hit = await this.#inPage<boolean>(contents,
          `(() => {
            ${options.selector !== undefined ? `if (document.querySelector(${JSON.stringify(options.selector)})) return true;` : ""}
            ${options.text !== undefined ? `if ((document.body.innerText || "").includes(${JSON.stringify(options.text)})) return true;` : ""}
            return false;
          })()`);
        if (hit) return "condition met";
      }
      await delay(400);
    }
    return "timed out waiting";
  }

  /** Files the page downloaded during this app run, newest last. */
  readonly #downloads: string[] = [];

  downloads(target?: BrowserTarget): readonly string[] {
    return [...(target === undefined ? this.#downloads : this.#ownedTab(target.owner, target.tabId).downloads)];
  }

  async scroll(direction: "up" | "down", amount = 600, target?: BrowserTarget): Promise<string> {
    const view = this.#entryView(target);
    const delta = direction === "down" ? amount : -amount;
    await this.#withAgentActivity(view, () => evaluateBrowserExpression(view.webContents, `window.scrollBy(0, ${delta}); return "ok";`));
    return `scrolled ${direction}`;
  }

  /**
   * PNG screenshot of the page, base64 (no data: prefix).
   *
   * Uses CDP rather than `capturePage()`: the latter returns an empty
   * image whenever the window is not being composited (hidden pane,
   * occluded or minimized window, some Wayland sessions), which is
   * exactly when an agent tends to ask for a screenshot.
   */
  async screenshot(region?: AnnotationRegion, target?: BrowserTarget): Promise<string> {
    if (target === undefined) {
      const view = this.#entryView();
      return this.#withAgentActivity(view, () => this.#screenshotContents(view.webContents, region));
    }
    this.#entryOwnedTab(target.owner, target.tabId, target.signal);
    // One at a time, so overlapping screenshots cannot restore each other's
    // temporary view.
    const capture = this.#screenshots.then(() => this.#captureShown(target, region));
    this.#screenshots = capture.catch(() => {});
    return capture;
  }

  /**
   * Only the active tab of an open, uncovered panel has a surface. Every other
   * tab waits at zero size, where a capture waits for a frame that never comes
   * and then fails with "Current display surface not available for capture".
   * Show the tab for the capture only: a screenshot is a read, so the user's
   * tab, panel and any unsaved drawing are left as they were.
   */
  async #captureShown(target: BrowserTarget, region?: AnnotationRegion): Promise<string> {
    const tab = this.#entryOwnedTab(target.owner, target.tabId, target.signal);
    if (this.#suspended) {
      throw new Error("The browser panel is covered by an app dialog or settings, so this tab cannot be captured right now.");
    }
    const previousId = this.#activeId;
    const wasVisible = this.#visible;
    const switching = previousId !== tab.id;
    if (switching && this.#overlay !== null) {
      throw new Error("The user is annotating or inspecting another browser tab, so this tab cannot be shown for a screenshot right now.");
    }
    if (switching) this.selectTab(tab.id);
    if (!wasVisible) this.setVisible(true);
    const revision = this.#presentationRevision;
    try {
      const { width, height } = tab.view.getBounds();
      if (width === 0 || height === 0) {
        throw new Error("The browser panel has no size yet, so this tab cannot be captured right now.");
      }
      // Bounded and cancellable, so one stuck capture cannot hold the queue.
      return await this.#withAgentActivity(tab.view, () =>
        untilCancelled(this.#screenshotContents(tab.view.webContents, region, target.signal), target.signal));
    } finally {
      // Undo only this capture's own changes, and only if no user or agent
      // asked for a tab or the panel since; a newer request wins.
      if (this.#presentationRevision === revision) {
        if (switching && previousId !== null && this.#tabs.some((candidate) => candidate.id === previousId)) {
          this.selectTab(previousId);
        }
        if (!wasVisible) this.setVisible(false);
      }
    }
  }

  async #screenshotContents(contents: WebContents, region?: AnnotationRegion, signal?: AbortSignal): Promise<string> {
    return this.#withDebugger(contents, async () => {
      // fromSurface:false renders from the compositor-independent path, so
      // it still produces pixels when the window is not being composited.
      // Guarded: a stuck capture must not hang the agent's tool call.
      const result = (await withTimeout(
        contents.debugger.sendCommand("Page.captureScreenshot", {
          format: "png",
          // fromSurface:false is the compositor-independent path, which is
          // what makes a full shot work on a window that is not being
          // composited — but it IGNORES `clip` and hands back the whole
          // pane. A cropped shot therefore has to come off the surface.
          fromSurface: region !== undefined,
          captureBeyondViewport: region !== undefined,
          ...(region !== undefined
            ? { clip: { ...region, scale: 1 } }
            : {}),
        }),
        8000,
      )) as { data: string };
      return result.data;
    }, signal).catch(async (surfaceError: unknown) => {
      const cause = surfaceError instanceof Error ? surfaceError.message : String(surfaceError);
      checkBrowserCancellation(signal);
      const image = await withTimeout(contents.capturePage(), 8000).catch((fallbackError: unknown) => {
        const fallback = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        throw new Error(`Capturing the page failed (${cause}), and so did the fallback capture (${fallback}).`);
      });
      if (image.isEmpty()) {
        throw new Error(`Capturing the page failed (${cause}), and the fallback capture was empty.`);
      }
      return image.toPNG().toString("base64");
    });
  }

  /** Open a tab and make it active; the agent's tools follow it. `localFiles` as in navigate. */
  newTab(url?: string, localFiles: LocalFiles = "none"): string {
    this.#createTab();
    if (url !== undefined && url.length > 0) {
      void this.navigate(url, false, undefined, localFiles).catch(() => {});
    }
    this.#emit();
    return this.#activeId ?? "";
  }

  selectTab(id: string): void {
    const selected = this.#tabs.find(tab => tab.id === id);
    if (!selected) return;
    this.#presentationRevision += 1;
    if (id !== this.#activeId) this.#stopOverlay();
    this.#activeId = id;
    this.#rememberAddress(selected);
    this.#layoutTabs();
    this.#emit();
  }

  /** Closing the last tab leaves a blank one, the way a browser does. */
  closeTab(id: string): void {
    const index = this.#tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    this.#presentationRevision += 1;
    if (id === this.#activeId) this.#stopOverlay();
    const [closed] = this.#tabs.splice(index, 1);
    if (closed !== undefined) this.#disposeView(closed.view);
    if (this.#activeId === id) {
      const next = this.#tabs[index] ?? this.#tabs[index - 1];
      this.#activeId = next?.id ?? null;
      if (next) this.#rememberAddress(next);
      else if (closed?.owner === null && !closed.usedByAgent) this.#address?.write(undefined);
    }
    if (this.#tabs.length === 0) this.#ensureView();
    this.#layoutTabs();
    this.#emit();
  }

  get viewport(): ViewportPreset {
    return this.#viewport;
  }

  get inspecting(): boolean {
    return this.#inspecting;
  }

  get annotating(): boolean {
    return this.#annotating;
  }

  /**
   * Emulate a phone or a tablet: the page gets that viewport and a mobile
   * user agent, and the view shrinks to match so the layout is the real
   * one, not a desktop page squeezed into a narrow box.
   */
  setViewport(preset: ViewportPreset): void {
    if (this.#viewport === preset) return;
    this.#viewport = preset;
    const contents = this.#view?.webContents;
    if (contents !== undefined) {
      contents.setUserAgent(preset === "responsive" ? plainUserAgent() : MOBILE_UA);
      this.reload();
    }
    this.#layoutTabs();
    this.#emit();
  }

  /**
   * Flip from the main process's own truth. Computing `!state.inspecting`
   * in the renderer means a click lands on whatever the last state event
   * said, so a mode changed elsewhere makes the next click a no-op.
   */
  toggleInspecting(): void {
    this.setInspecting(!this.#inspecting);
  }

  toggleAnnotating(): void {
    this.setAnnotating(!this.#annotating);
  }

  setInspecting(on: boolean): void {
    this.#setOverlay("inspect", on);
  }

  setAnnotating(on: boolean): void {
    this.#setOverlay("annotate", on);
  }

  #setOverlay(mode: BrowserOverlay["mode"], on: boolean): void {
    if (!on) {
      if (this.#overlay?.mode === mode) this.#stopOverlay();
      this.#emit();
      return;
    }
    this.#stopOverlay();
    const tab = this.#tabs.find(entry => entry.id === this.#activeId);
    // Owned tabs are an agent UI surface, never a source of user-authored attachments.
    if (!tab || tab.owner !== null) { this.#emit(); return; }
    this.#overlay = { contents: tab.view.webContents, nonce: randomUUID(), mode };
    this.#inspecting = mode === "inspect";
    this.#annotating = mode === "annotate";
    this.#installOverlay(this.#overlay);
    this.#emit();
  }

  async #overlayCommand(contents: WebContents, code: string): Promise<unknown> {
    return contents.executeJavaScriptInIsolatedWorld(OVERLAY_WORLD, [{ code }]);
  }

  #installOverlay(overlay: BrowserOverlay): void {
    void this.#overlayCommand(overlay.contents, overlayScript(overlay.mode === "inspect" ? INSPECT_SCRIPT : ANNOTATE_SCRIPT, overlay.nonce))
      .catch(() => { if (this.#overlay === overlay) { this.#stopOverlay(); this.#emit(); } });
  }

  #stopOverlay(): void {
    const overlay = this.#overlay;
    this.#overlay = null;
    this.#inspecting = false;
    this.#annotating = false;
    if (overlay) void this.#overlayCommand(overlay.contents, "window.__agencInspect?.stop(); window.__agencDraw?.stop();").catch(() => {});
  }

  #activeOverlay(overlay: BrowserOverlay): boolean {
    return this.#overlay === overlay && this.#onScreen && this.#view?.webContents === overlay.contents
      && this.#tabs.some(tab => tab.view.webContents === overlay.contents && tab.owner === null);
  }

  /** Only the currently armed isolated-world overlay may report a user gesture. */
  #handlePageMessage(contents: WebContents, message: string): void {
    const overlay = this.#overlay;
    if (!overlay || overlay.contents !== contents || !this.#activeOverlay(overlay) || message.length > 20_000) return;
    const prefix = OVERLAY_MESSAGE + overlay.nonce + ":";
    if (!message.startsWith(prefix)) return;
    const rest = message.slice(prefix.length);
    const separator = rest.indexOf(":");
    if (separator < 0) return;
    const kind = rest.slice(0, separator);
    let parsed: unknown;
    try { parsed = JSON.parse(rest.slice(separator + 1)); } catch { return; }
    if (kind === "pick" && overlay.mode === "inspect") {
      const result = pickMessageSchema.safeParse(parsed);
      if (result.success) {
        const pick = result.data;
        this.#stopOverlay();
        this.#emit();
        this.#onContext(
          [
            "Element picked in the browser panel:",
            `- page: ${pick.url}`,
            `- selector: ${pick.selector}`,
            `- size: ${pick.width} x ${pick.height}`,
            ...(pick.role.length > 0 ? [`- role: ${pick.role}`] : []),
            ...(pick.name.length > 0 ? [`- name: ${pick.name}`] : []),
            ...(pick.text.length > 0 ? ["", "Text:", pick.text] : []),
            "",
            "HTML:",
            "```html",
            pick.html,
            "```",
          ].join("\n"),
        );
      }
      return;
    }
    if (kind === "closed" && overlay.mode === "annotate" && parsed === null) {
      this.#stopOverlay();
      this.#emit();
      return;
    }
    if (kind === "annotate" && overlay.mode === "annotate") {
      const result = annotationMessageSchema.safeParse(parsed);
      if (!result.success) return;
      const value = result.data;
      const region = value.region === null ? null : { x: value.region.x1 + value.scrollX, y: value.region.y1 + value.scrollY,
        width: value.region.x2 - value.region.x1, height: value.region.y2 - value.region.y1 };
      if (region && (!Object.values(region).every(Number.isFinite) || region.width < 0 || region.height < 0 || region.width > 20_000 || region.height > 20_000)) return;
      void this.#captureAnnotation(overlay, region);
    }
  }

  /**
   * The drawing belongs in the shot; its toolbar does not. What goes to
   * the chat is the marked region, padded a little, not the whole page:
   * circling a button should send that button.
   */
  async #captureAnnotation(overlay: BrowserOverlay, region: AnnotationRegion | null): Promise<void> {
    const contents = overlay.contents;
    const project = this.#saves.project;
    const stillCurrent = () => this.#activeOverlay(overlay) && project === this.#saves.project;
    try {
      await this.#overlayCommand(contents, "window.__agencDraw?.hideBar()");
      if (!stillCurrent()) return;
      const target = await this.#saveScreenshot(contents, this.#saves.folder(), region === null ? undefined : padRegion(region), stillCurrent);
      if (target !== null && stillCurrent()) this.#onImage(target);
    } catch { /* A failed or stale capture must not inject anything into the composer. */ }
    finally {
      await this.#overlayCommand(contents, "window.__agencDraw?.showBar()").catch(() => {});
    }
  }

  consoleMessages(target?: BrowserTarget): readonly string[] {
    return [...(target === undefined ? this.#console : this.#ownedTab(target.owner, target.tabId).messages)];
  }

  /**
   * Save what the pane is showing, next to everything else the browser
   * writes, and hand the path back so the UI can reveal it.
   */
  async saveScreenshot(region?: AnnotationRegion): Promise<string> {
    return (await this.#saveScreenshot(this.#ensureView().webContents, this.#saves.folder(), region))!;
  }

  async #saveScreenshot(contents: WebContents, directory: string, region?: AnnotationRegion, stillCurrent: () => boolean = () => true): Promise<string | null> {
    const data = await this.#screenshotContents(contents, region);
    if (!stillCurrent()) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const target = join(directory, `screenshot-${stamp}-${randomUUID().slice(0, 8)}.png`);
    await mkdir(directory, { recursive: true });
    if (!stillCurrent()) return null;
    await writeFile(target, Buffer.from(data, "base64"));
    this.#downloads.push(target);
    return target;
  }

  get persistSession(): boolean {
    return this.#persistSession;
  }

  /**
   * Cookies and storage either survive a restart or die with the view.
   * Switching means a different Chromium session, so the view is rebuilt;
   * the pane reopens on a blank page rather than pretending to keep one.
   */
  setPersistSession(persist: boolean): void {
    if (this.#persistSession === persist) return;
    this.#persistSession = persist;
    if (!persist) this.#address?.write(undefined);
    const wasVisible = this.#visible;
    this.destroy();
    this.#visible = wasVisible;
    this.#applyVisibility();
    this.#emit();
  }

  async clearBrowsingData(): Promise<void> {
    this.#address?.write(undefined);
    const names = new Set([...this.#partitionNames, this.#partitionName]);
    await Promise.all([...names].map(async name => {
      const partition = electronSession.fromPartition(name);
      await partition.clearStorageData();
      await partition.clearCache();
    }));
    this.forgetSites();
  }

  get #partitionName(): string {
    // No `persist:` prefix means Chromium keeps the session in memory only.
    return this.#persistSession ? AGENT_PARTITION : TEMP_PARTITION;
  }

  destroy(): void {
    this.#visible = false;
    this.#stopOverlay();
    const tabs = this.#tabs;
    this.#tabs = [];
    this.#activeId = null;
    for (const tab of tabs) this.#disposeView(tab.view);
  }

  #disposeView(view: WebContentsView): void {
    if (view !== null) {
      if (this.#window && !this.#window.isDestroyed() && this.#window.contentView.children.includes(view)) {
        this.#window.contentView.removeChildView(view);
      }
      view.webContents.close();
    }
  }
}

/** What Electron says when a script was meant for a frame that is no longer there. Nothing has run then. */
const FRAME_LEFT = "Render frame was disposed before WebFrameMain could be accessed";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reject after `ms` so a wedged CDP call cannot hang a tool call. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}
