/**
 * The command palette: actions, matching, order, keys, and the row labels.
 * React renders into a small DOM installed before react-dom loads, so the
 * real input, list, and portal are what these tests press.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Root } from "react-dom/client";
import type { SessionInfo } from "../../../shared/types.js";
import type { SessionMetaMap } from "../sessionMeta.js";
import type { MarketPlaceAsk } from "../market.js";
import type { PaletteCommands } from "./SearchPalette.js";

type Listener = { fn: EventListener; capture: boolean };

class PaletteNode extends EventTarget {
  nodeType = 0;
  nodeName = "";
  parentNode: PaletteNode | null = null;
  childNodes: PaletteNode[] = [];
  ownerDocument: PaletteDocument | null = null;
  nodeValue: string | null = null;
  private listeners = new Map<string, Listener[]>();

  get nextSibling(): PaletteNode | null {
    const kids = this.parentNode?.childNodes;
    if (kids === undefined) return null;
    return kids[kids.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue ?? "";
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(value: string) {
    if (this.nodeType === 3 || this.nodeType === 8) {
      this.nodeValue = value;
      return;
    }
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value) this.appendChild((this.ownerDocument ?? (this as unknown as PaletteDocument)).createTextNode(value));
  }

  appendChild<T extends PaletteNode>(child: T): T {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends PaletteNode>(child: T, before: PaletteNode | null): T {
    if (before === null) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    const at = this.childNodes.indexOf(before);
    child.parentNode = this;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child);
    return child;
  }

  removeChild<T extends PaletteNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }

  contains(other: PaletteNode | null): boolean {
    let node: PaletteNode | null = other;
    while (node !== null) {
      if (node === this) return true;
      node = node.parentNode;
    }
    return false;
  }

  addEventListener(type: string, fn: EventListener, options?: boolean | AddEventListenerOptions): void {
    const capture = options === true || (typeof options === "object" && options?.capture === true);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: EventListener, options?: boolean | EventListenerOptions): void {
    const capture = options === true || (typeof options === "object" && options?.capture === true);
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((entry) => entry.fn !== fn || entry.capture !== capture));
  }

  private invoke(event: Event, capture: boolean): void {
    Object.defineProperty(event, "currentTarget", { configurable: true, value: this });
    for (const entry of [...(this.listeners.get(event.type) ?? [])]) {
      if (entry.capture !== capture) continue;
      entry.fn.call(this, event);
      if ((event as Event & { cancelBubble?: boolean }).cancelBubble) return;
    }
  }

  dispatchEvent(event: Event): boolean {
    const chain: PaletteNode[] = [this];
    if (event.bubbles) {
      let parent = this.parentNode;
      while (parent !== null) {
        chain.push(parent);
        parent = parent.parentNode;
      }
      const view = this.ownerDocument?.defaultView;
      if (view !== undefined && !chain.includes(view)) chain.push(view);
    }
    Object.defineProperty(event, "target", { configurable: true, value: this });
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      chain[index]!.invoke(event, true);
      if ((event as Event & { cancelBubble?: boolean }).cancelBubble) return !event.defaultPrevented;
    }
    for (const node of chain) {
      node.invoke(event, false);
      if ((event as Event & { cancelBubble?: boolean }).cancelBubble) return !event.defaultPrevented;
    }
    return !event.defaultPrevented;
  }
}

class PaletteElement extends PaletteNode {
  override nodeType = 1;
  tagName = "";
  id = "";
  className = "";
  type = "";
  value = "";
  tabIndex = 0;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  scrolls = 0;
  style: { setProperty: (name: string, value: string) => void } = { setProperty: () => {} };
  private attrs = new Map<string, string>();

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    if (this.nodeName === "INPUT" && this.type === "") this.type = "text";
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name.startsWith("on")) (this as unknown as Record<string, unknown>)[name] = () => {};
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  setAttributeNS(_ns: string, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
  }

  scrollIntoView(): void {
    this.scrolls += 1;
  }
}

class PaletteDocument extends PaletteNode {
  override nodeType = 9;
  override nodeName = "#document";
  documentElement!: PaletteElement;
  body!: PaletteElement;
  head!: PaletteElement;
  activeElement: PaletteElement | null = null;
  defaultView!: PaletteNode;
  hidden = false;
  visibilityState = "visible";
  compatMode = "CSS1Compat";

  constructor() {
    super();
    this.ownerDocument = this;
  }

  createElement(tag: string): PaletteElement {
    const element = new PaletteElement(tag);
    element.ownerDocument = this;
    return element;
  }

  createElementNS(ns: string, tag: string): PaletteElement {
    const element = this.createElement(tag);
    element.namespaceURI = ns;
    return element;
  }

  createTextNode(text: string): PaletteNode {
    const node = new PaletteNode();
    node.nodeType = 3;
    node.nodeName = "#text";
    node.nodeValue = text;
    node.ownerDocument = this;
    return node;
  }

  createComment(text: string): PaletteNode {
    const node = this.createTextNode(text);
    node.nodeType = 8;
    node.nodeName = "#comment";
    return node;
  }

  getElementById(id: string): PaletteElement | null {
    const walk = (node: PaletteNode): PaletteElement | null => {
      if (node instanceof PaletteElement && (node.id === id || node.getAttribute("id") === id)) return node;
      for (const child of [...node.childNodes]) {
        const found = walk(child);
        if (found !== null) return found;
      }
      return null;
    };
    return walk(this);
  }
}

const openExternal = vi.fn(async (_url: string) => {});
const document = new PaletteDocument();
const windowNode = new PaletteNode();
windowNode.ownerDocument = document;
document.defaultView = windowNode;
const html = document.createElement("html");
const head = document.createElement("head");
const body = document.createElement("body");
document.appendChild(html);
html.appendChild(head);
html.appendChild(body);
document.documentElement = html;
document.body = body;
document.head = head;
document.activeElement = body;

const view = Object.assign(windowNode, {
  document,
  top: windowNode,
  self: windowNode,
  navigator: { userAgent: "vitest" },
  location: { protocol: "http:" },
  getSelection: () => ({ rangeCount: 0 }),
  matchMedia: (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }),
  agenc: { browserSuspend: () => {}, openExternal, platform: "linux" },
  HTMLElement: PaletteElement,
  Element: PaletteElement,
  Node: PaletteNode,
  Document: PaletteDocument,
  HTMLIFrameElement: class HTMLIFrameElement {},
});
const previousWindow = (globalThis as { window?: unknown }).window;
const previousDocument = (globalThis as { document?: unknown }).document;
const hadWindow = "window" in globalThis;
const hadDocument = "document" in globalThis;
Object.assign(globalThis, { window: view, document });
const consoleError = console.error;
console.error = (...args: unknown[]) => {
  if (String(args[0] ?? "").includes("not configured to support act")) return;
  consoleError(...args);
};

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  BUG_REPORT_URL,
  SearchPalette,
  applyPaletteKey,
  buildPaletteRows,
  paletteActions,
  shortcutAria,
  shortcutLabel,
  toggledAppTheme,
} = await import("./SearchPalette.js");
const { askMarketPlace, followMarketPlace } = await import("../market.js");

function session(id: string, cwd?: string): SessionInfo {
  return { sessionId: id, ...(cwd !== undefined ? { cwd } : {}) };
}

function commands(patch: Partial<PaletteCommands> = {}): PaletteCommands & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    newChat: () => calls.push("new-chat"),
    newChatShortcut: "CommandOrControl+N",
    openMarket: () => calls.push("open-market"),
    openMarketJobs: () => calls.push("open-market-jobs"),
    postRequest: () => calls.push("post-request"),
    openSettings: () => calls.push("open-settings"),
    openShortcuts: () => calls.push("open-shortcuts"),
    openPlugins: () => calls.push("open-plugins"),
    appTheme: "dark",
    setAppTheme: (theme) => calls.push(`theme:${theme}`),
    ...patch,
  };
}

const ACTION_NAMES = [
  "New chat",
  "Open Market",
  "Open Market jobs",
  "Post a request",
  "Open Settings",
  "Open Shortcuts",
  "Open Plugins",
  "Switch light and dark",
  "Report a problem",
];

function names(rows: readonly { name: string }[]): string[] {
  return rows.map((row) => row.name);
}

let root: Root | null = null;

function elements(): PaletteElement[] {
  const found: PaletteElement[] = [];
  const walk = (node: PaletteNode): void => {
    if (node instanceof PaletteElement) found.push(node);
    for (const child of node.childNodes) walk(child);
  };
  walk(document.body);
  return found;
}

function options(): PaletteElement[] {
  return elements().filter((element) => element.getAttribute("role") === "option");
}

function field(): PaletteElement {
  const input = elements().find((element) => element.nodeName === "INPUT");
  if (input === undefined) throw new Error("palette input missing");
  return input;
}

async function show(props: {
  sessions?: readonly SessionInfo[];
  sessionMeta?: SessionMetaMap;
  models?: readonly { id: string; label: string }[];
  commands?: PaletteCommands;
  onPick?: (session: SessionInfo) => void;
  onPickModel?: (id: string) => void;
  onClose?: () => void;
} = {}): Promise<{ readonly onPick: ReturnType<typeof vi.fn>; readonly onClose: ReturnType<typeof vi.fn>; readonly commands: PaletteCommands & { calls: string[] } }> {
  const paletteCommands = (props.commands ?? commands()) as PaletteCommands & { calls: string[] };
  const onPick = vi.fn(props.onPick ?? (() => {}));
  const onClose = vi.fn(props.onClose ?? (() => {}));
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root!.render(createElement(SearchPalette, {
      sessions: props.sessions ?? [],
      sessionMeta: props.sessionMeta ?? {},
      commands: paletteCommands,
      onPick,
      onClose,
      ...(props.models !== undefined ? { models: props.models, onPickModel: props.onPickModel ?? (() => {}) } : {}),
    }));
  });
  return { onPick, onClose, commands: paletteCommands };
}

async function press(key: string): Promise<void> {
  await act(async () => {
    field().dispatchEvent(Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), { key }));
  });
}

async function typeQuery(text: string): Promise<void> {
  await act(async () => {
    const input = field();
    const tracker = (input as PaletteElement & { _valueTracker?: { setValue: (value: string) => void } })._valueTracker;
    tracker?.setValue("");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  openExternal.mockClear();
});

afterAll(() => {
  console.error = consoleError;
  const globals = globalThis as { window?: unknown; document?: unknown };
  if (hadWindow) globals.window = previousWindow;
  else delete globals.window;
  if (hadDocument) globals.document = previousDocument;
  else delete globals.document;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  document.body.textContent = "";
  await Promise.resolve();
  const stop = followMarketPlace(() => {});
  stop();
  await Promise.resolve();
});

describe("palette actions", () => {
  it("lists every action and runs the one that was chosen", () => {
    const palette = commands();
    const actions = paletteActions(palette);
    expect(actions.map((action) => action.name)).toEqual(ACTION_NAMES);
    for (const action of actions) {
      if (action.id === "report-problem" || action.id === "switch-theme") continue;
      action.run();
    }
    expect(palette.calls).toEqual([
      "new-chat",
      "open-market",
      "open-market-jobs",
      "post-request",
      "open-settings",
      "open-shortcuts",
      "open-plugins",
    ]);
    actions.find((action) => action.id === "switch-theme")!.run();
    expect(palette.calls.at(-1)).toBe("theme:light");
    const light = commands({ appTheme: "light" });
    paletteActions(light).find((action) => action.id === "switch-theme")!.run();
    expect(light.calls).toEqual(["theme:dark"]);
  });

  it("shows the New chat shortcut from Settings and spells it for aria-keyshortcuts", () => {
    expect(shortcutLabel("CommandOrControl+N")).toBe("Ctrl/Cmd N");
    expect(shortcutAria("CommandOrControl+N")).toBe("Control+N Meta+N");
    const action = paletteActions(commands())[0]!;
    expect(action.shortcut).toBe("Ctrl/Cmd N");
    expect(action.ariaKeyshortcuts).toBe("Control+N Meta+N");
    const custom = paletteActions(commands({ newChatShortcut: "Alt+Shift+G" }))[0]!;
    expect(custom.shortcut).toBe("Alt Shift G");
    expect(custom.ariaKeyshortcuts).toBe("Alt+Shift+G");
    expect(shortcutAria("CommandOrControl+Shift+N")).toBe("Control+Shift+N Meta+Shift+N");
  });

  it("switches system theme to the opposite of the screen", () => {
    view.matchMedia = () => ({ matches: true, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    expect(toggledAppTheme("system")).toBe("light");
    view.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    expect(toggledAppTheme("system")).toBe("dark");
    const palette = commands({ appTheme: "system" });
    paletteActions(palette).find((action) => action.id === "switch-theme")!.run();
    expect(palette.calls).toEqual(["theme:dark"]);
  });

  it("opens the bug report form", () => {
    paletteActions(commands()).find((action) => action.id === "report-problem")!.run();
    expect(openExternal).toHaveBeenCalledWith(BUG_REPORT_URL);
    expect(BUG_REPORT_URL).toContain("issues/new?template=bug_report.yml");
  });
});

describe("matching and order", () => {
  const sessions = [
    session("active", "/work/alpha"),
    session("other", "/work/beta"),
    session("old", "/work/archive"),
  ];
  const meta: SessionMetaMap = {
    active: { title: "Market notes" },
    old: { title: "Old market", archived: true },
  };
  const models = [
    { id: "gpt-market", label: "Market Mini" },
    { id: "claude", label: "Claude" },
  ];

  function rows(query: string) {
    return buildPaletteRows({
      query,
      sessions,
      sessionMeta: meta,
      models,
      actions: paletteActions(commands()),
      onPick: () => {},
      onPickModel: () => {},
    });
  }

  it("puts recent chats ahead of actions when the field is empty, and hides models", () => {
    const listed = rows("");
    expect(names(listed)).toEqual(["Market notes", "beta", "Old market", ...ACTION_NAMES]);
    expect(listed.map((row) => row.kind).filter((kind) => kind === "model")).toEqual([]);
    expect(listed.find((row) => row.id === "old")?.kind).toBe("archived chat");
    expect(listed.find((row) => row.id === "active")?.kind).toBe("chat");
  });

  it("ranks active chats ahead of archived ones and keeps eight", () => {
    const many = Array.from({ length: 9 }, (_, index) => session(`s${index}`, `/work/chat-${index}`));
    const archived = [session("a1", "/work/hidden-a"), session("a2", "/work/hidden-b")];
    const metaRows: SessionMetaMap = { a1: { archived: true }, a2: { archived: true } };
    const listed = buildPaletteRows({
      query: "",
      sessions: [...many, ...archived],
      sessionMeta: metaRows,
      actions: paletteActions(commands()),
      onPick: () => {},
    });
    const chats = listed.filter((row) => row.kind === "chat" || row.kind === "archived chat");
    expect(chats).toHaveLength(8);
    expect(chats.every((row) => row.kind === "chat")).toBe(true);
    expect(listed.filter((row) => row.kind === "action")).toHaveLength(ACTION_NAMES.length);
  });

  it("matches names and keywords without caring about case, then chats, models, actions", () => {
    expect(names(rows("MARKET"))).toEqual([
      "Market notes",
      "Old market",
      "Market Mini",
      "Open Market",
      "Open Market jobs",
      "Post a request",
    ]);
    expect(rows("MARKET").map((row) => row.kind)).toEqual([
      "chat",
      "archived chat",
      "model",
      "action",
      "action",
      "action",
    ]);
    expect(names(rows("jobs"))).toEqual(["Open Market jobs"]);
    expect(names(rows("plugin"))).toEqual(["Open Plugins"]);
    expect(names(rows("hotkeys"))).toEqual(["Open Shortcuts"]);
    expect(names(rows("preferences"))).toEqual(["Open Settings"]);
    expect(names(rows("dark"))).toEqual(["Switch light and dark"]);
    expect(names(rows("BUG"))).toEqual(["Report a problem"]);
    expect(names(rows("session"))).toEqual(["New chat"]);
    expect(rows("zzzz")).toEqual([]);
  });

  it("still finds a chat by its folder, and caps models at eight", () => {
    expect(names(rows("beta"))).toEqual(["beta"]);
    const manyModels = Array.from({ length: 9 }, (_, index) => ({ id: `m${index}`, label: `Model ${index}` }));
    const listed = buildPaletteRows({
      query: "model",
      sessions: [],
      sessionMeta: {},
      models: manyModels,
      actions: paletteActions(commands()),
      onPick: () => {},
    });
    expect(listed.filter((row) => row.kind === "model")).toHaveLength(8);
  });
});

describe("keyboard navigation", () => {
  it("moves one highlight across the whole list and activates or closes", () => {
    const palette = commands();
    const rows = buildPaletteRows({
      query: "market",
      sessions: [session("chat", "/work/market")],
      sessionMeta: { chat: { title: "Market chat" } },
      models: [{ id: "m", label: "Market model" }],
      actions: paletteActions(palette),
      onPick: () => palette.calls.push("pick-chat"),
      onPickModel: () => palette.calls.push("pick-model"),
    });
    expect(rows.map((row) => row.kind)).toEqual(["chat", "model", "action", "action", "action"]);
    let highlight = 0;
    const move = (key: string): void => {
      const action = applyPaletteKey(key, highlight, rows.length);
      if (action.type === "move") highlight = action.highlight;
      if (action.type === "activate") rows[highlight]!.run();
    };
    expect(applyPaletteKey("ArrowUp", 0, rows.length)).toEqual({ type: "move", highlight: 0 });
    move("ArrowDown");
    expect(rows[highlight]!.kind).toBe("model");
    move("ArrowDown");
    expect(rows[highlight]!.id).toBe("open-market");
    for (let step = 0; step < 10; step += 1) move("ArrowDown");
    expect(highlight).toBe(rows.length - 1);
    expect(rows[highlight]!.name).toBe("Post a request");
    move("Enter");
    expect(palette.calls).toEqual(["post-request"]);
    expect(applyPaletteKey("Escape", highlight, rows.length)).toEqual({ type: "close" });
    expect(applyPaletteKey("Enter", 0, 0)).toEqual({ type: "none" });
    expect(applyPaletteKey("a", 0, 3)).toEqual({ type: "none" });
  });
});

describe("askMarketPlace", () => {
  it("opens Jobs or Hire's post form, once, including a second subscriber in the same turn", () => {
    const seen: MarketPlaceAsk[] = [];
    const stop = followMarketPlace((ask) => seen.push(ask));
    askMarketPlace({ place: "jobs" });
    askMarketPlace({ place: "hire", post: true });
    askMarketPlace({ place: "hire", post: false } as unknown as MarketPlaceAsk);
    expect(seen).toEqual([{ place: "jobs" }, { place: "hire", post: true }]);
    stop();
    const again: string[] = [];
    const stopAgain = followMarketPlace((ask) => again.push(ask.place));
    expect(again).toEqual(["hire"]);
    stopAgain();
  });

  it("forgets the ask after this turn once Market has read it", async () => {
    const seen: string[] = [];
    const stop = followMarketPlace((ask) => seen.push(ask.place));
    askMarketPlace({ place: "jobs" });
    expect(seen).toEqual(["jobs"]);
    stop();
    await Promise.resolve();
    const later: string[] = [];
    const stopLater = followMarketPlace((ask) => later.push(ask.place));
    expect(later).toEqual([]);
    stopLater();
  });
});

describe("the palette on screen", () => {
  it("labels every row, points the field at the highlighted one, and shows the shortcut", async () => {
    await show({
      sessions: [session("live", "/work/alpha"), session("old", "/work/old")],
      sessionMeta: { live: { title: "Alpha chat" }, old: { title: "Old chat", archived: true } },
      models: [{ id: "gpt", label: "GPT" }],
    });
    const input = field();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-activedescendant")).toBe("search-row-0");
    expect(input.getAttribute("placeholder")).toBe("search chats, models, and actions");
    const rows = options();
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Alpha chat, chat",
      "Old chat, archived chat",
      ...ACTION_NAMES.map((name) => `${name}, action`),
    ]);
    expect(rows[0]!.className).toContain("hot");
    expect(rows[0]!.getAttribute("aria-selected")).toBe("true");
    const newer = rows.find((row) => row.getAttribute("aria-label") === "New chat, action");
    expect(newer?.getAttribute("aria-keyshortcuts")).toBe("Control+N Meta+N");
    expect(newer?.textContent).toContain("Ctrl/Cmd N");
    expect(elements().filter((element) => element.getAttribute("role") === "group").map((element) => element.getAttribute("aria-label"))).toEqual(["Chats", "Actions"]);
    expect(rows[0]!.scrolls).toBeGreaterThan(0);
  });

  it("moves with the arrows across chats, models, and actions, then runs the highlighted row", async () => {
    const palette = commands();
    const shown = await show({
      sessions: [session("chat", "/work/market-chat")],
      sessionMeta: { chat: { title: "Market chat" } },
      models: [{ id: "m", label: "Market model" }],
      commands: palette,
      onPickModel: (id) => palette.calls.push(`model:${id}`),
    });
    await typeQuery("market");
    expect(options().map((row) => row.getAttribute("aria-label"))).toEqual([
      "Market chat, chat",
      "Market model, model",
      "Open Market, action",
      "Open Market jobs, action",
      "Post a request, action",
    ]);
    expect(elements().filter((element) => element.getAttribute("role") === "group").map((element) => element.getAttribute("aria-label"))).toEqual(["Chats", "Models", "Actions"]);
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-0");
    await press("ArrowDown");
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-1");
    expect(document.getElementById("search-row-1")!.className).toContain("hot");
    expect(document.getElementById("search-row-1")!.scrolls).toBeGreaterThan(0);
    await press("ArrowDown");
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-2");
    await press("ArrowUp");
    await press("Enter");
    expect(palette.calls).toEqual(["model:m"]);
    expect(shown.onClose).toHaveBeenCalledOnce();
    expect(shown.onPick).not.toHaveBeenCalled();
  });

  it("runs each action from the field, including report and theme, and Escape closes", async () => {
    const palette = commands();
    const shown = await show({ commands: palette });
    const run = async (query: string, call: string): Promise<void> => {
      await typeQuery(query);
      await press("Enter");
      expect(palette.calls.at(-1) ?? (openExternal.mock.calls.length > 0 ? "report" : "")).toBe(call);
    };
    await run("new chat", "new-chat");
    await run("open market jobs", "open-market-jobs");
    await run("post a request", "post-request");
    await run("shortcuts", "open-shortcuts");
    await run("plugins", "open-plugins");
    await run("settings", "open-settings");
    await typeQuery("open market");
    const market = options().find((row) => row.getAttribute("aria-label") === "Open Market, action");
    expect(market).toBeDefined();
    await act(async () => {
      market!.dispatchEvent(Object.assign(new Event("click", { bubbles: true, cancelable: true }), { button: 0 }));
    });
    expect(palette.calls).toContain("open-market");
    await typeQuery("dark");
    await press("Enter");
    expect(palette.calls.at(-1)).toBe("theme:light");
    await typeQuery("problem");
    await press("Enter");
    expect(openExternal).toHaveBeenCalledWith(BUG_REPORT_URL);
    const closes = shown.onClose.mock.calls.length;
    await press("Escape");
    expect(shown.onClose.mock.calls.length).toBe(closes + 1);
    await typeQuery("zzzz");
    expect(document.body.textContent).toContain("No matches");
    expect(field().hasAttribute("aria-activedescendant")).toBe(false);
    await press("ArrowDown");
    await press("Enter");
    expect(shown.onClose.mock.calls.length).toBe(closes + 1);
  });

  it("resets the highlight when the query changes and stops at the ends", async () => {
    await show({
      sessions: [session("a", "/work/a"), session("b", "/work/b")],
      sessionMeta: { a: { title: "Alpha" }, b: { title: "Beta" } },
    });
    await press("ArrowDown");
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-1");
    await typeQuery("alpha");
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-0");
    await typeQuery("");
    const last = options().length - 1;
    for (let step = 0; step < last + 3; step += 1) await press("ArrowDown");
    expect(field().getAttribute("aria-activedescendant")).toBe(`search-row-${last}`);
    await press("ArrowUp");
    expect(field().getAttribute("aria-activedescendant")).toBe(`search-row-${last - 1}`);
    for (let step = 0; step < last + 3; step += 1) await press("ArrowUp");
    expect(field().getAttribute("aria-activedescendant")).toBe("search-row-0");
  });
});
