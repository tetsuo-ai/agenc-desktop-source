import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachFind, findPattern } from "./chatFind.js";

// No DOM library is installed, so this is the small part of a page Find uses:
// a node tree with selectors, a tree walker, ranges, CSS highlights and a
// mutation observer. All text is synthetic.

const observers = new Set<FakeObserver>();
const watched = new Set(["hidden", "inert", "aria-hidden", "open"]);

class FakeNode extends EventTarget {
  parentNode: FakeElement | null = null;
  get parentElement() { return this.parentNode; }
  get isConnected(): boolean {
    let node: FakeNode = this;
    while (node.parentNode) node = node.parentNode;
    return node === page.html;
  }
  contains(node: FakeNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.childNodes.splice(parent.childNodes.indexOf(this), 1);
    this.parentNode = null;
    changed(parent);
  }
  get textContent(): string { return ""; }
}

class FakeText extends FakeNode {
  #data: string;
  constructor(data: string) { super(); this.#data = data; }
  get data() { return this.#data; }
  set data(value: string) { this.#data = value; changed(this); }
  get length() { return this.#data.length; }
  override get textContent() { return this.#data; }
}

class FakeElement extends FakeNode {
  readonly childNodes: FakeNode[] = [];
  readonly attributes = new Map<string, string>();
  value = "";
  type = "";
  placeholder = "";
  title = "";
  readonly scrollWidth = 0;
  readonly scrollHeight = 0;
  readonly clientWidth = 0;
  readonly clientHeight = 0;
  scrollTop = 0;
  constructor(readonly localName: string) { super(); }
  get className() { return this.getAttribute("class") ?? ""; }
  set className(value: string) { this.setAttribute("class", value); }
  override get textContent(): string { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(value: string) {
    for (const node of [...this.childNodes]) node.remove();
    if (value) this.append(value);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (watched.has(name)) changed(this);
  }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  hasAttribute(name: string) { return this.attributes.has(name); }
  append(...nodes: (FakeNode | string)[]) {
    for (const item of nodes) {
      const node = typeof item === "string" ? new FakeText(item) : item;
      node.remove();
      node.parentNode = this;
      this.childNodes.push(node);
    }
    changed(this);
  }
  matches(selector: string) { return matchList(this, selector); }
  closest(selector: string): FakeElement | null {
    for (let at: FakeElement | null = this; at; at = at.parentNode) if (at.matches(selector)) return at;
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return descendants(this).filter((node): node is FakeElement => node instanceof FakeElement && node.matches(selector));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  checkVisibility() { return !this.closest("[hidden]"); }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  getClientRects() { return []; }
  focus() { page.activeElement = this; }
  select() {}
  click() { this.dispatchEvent(new Event("click")); }
}

function descendants(root: FakeNode): FakeNode[] {
  return root instanceof FakeElement ? root.childNodes.flatMap(node => [node, ...descendants(node)]) : [];
}

function changed(node: FakeNode) {
  for (const observer of observers) {
    if (observer.queued || !observer.targets.some(target => target.contains(node))) continue;
    observer.queued = true;
    queueMicrotask(() => {
      observer.queued = false;
      if (observers.has(observer)) observer.callback();
    });
  }
}

class FakeObserver {
  targets: FakeNode[] = [];
  queued = false;
  constructor(readonly callback: () => void) {}
  observe(target: FakeNode) { this.targets.push(target); observers.add(this); }
  disconnect() { this.targets = []; observers.delete(this); }
}

// Selector lists with compound parts, :is(), :not() and the child and descendant combinators.
function splitTop(text: string, at: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (!depth && at.test(c)) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map(part => part.trim()).filter(Boolean);
}

function matchList(el: FakeElement, list: string): boolean {
  return splitTop(list, /,/).some(selector => {
    const steps = splitTop(selector.replace(/\s*>\s*/g, " > "), /\s/);
    return matchSteps(el, steps);
  });
}

function matchSteps(el: FakeElement, steps: string[]): boolean {
  if (!matchCompound(el, steps.at(-1)!)) return false;
  if (steps.length === 1) return true;
  const rest = steps.slice(0, -1);
  if (rest.at(-1) === ">") return !!el.parentNode && matchSteps(el.parentNode, rest.slice(0, -1));
  for (let at = el.parentNode; at; at = at.parentNode) if (matchSteps(at, rest)) return true;
  return false;
}

function matchCompound(el: FakeElement, compound: string): boolean {
  let rest = compound;
  while (rest) {
    let m: RegExpExecArray | null;
    if ((m = /^[a-z][\w-]*/i.exec(rest))) {
      if (el.localName !== m[0].toLowerCase()) return false;
    } else if ((m = /^\.([\w-]+)/.exec(rest))) {
      if (!el.className.split(/\s+/).includes(m[1]!)) return false;
    } else if ((m = /^\[([\w-]+)(?:=(["'])(.*?)\2)?\]/.exec(rest))) {
      if (m[2] ? el.getAttribute(m[1]!) !== m[3] : !el.hasAttribute(m[1]!)) return false;
    } else if ((m = /^:(is|not)\(/.exec(rest))) {
      let depth = 1, end = m[0].length;
      while (depth) { const c = rest[end++]; if (c === "(") depth++; else if (c === ")") depth--; }
      const inner = matchList(el, rest.slice(m[0].length, end - 1));
      if (m[1] === "is" ? !inner : inner) return false;
      rest = rest.slice(end);
      continue;
    } else throw new Error("Unsupported selector " + compound);
    rest = rest.slice(m[0].length);
  }
  return true;
}

class FakeRange {
  startContainer!: FakeText;
  startOffset = 0;
  endContainer!: FakeText;
  endOffset = 0;
  setStart(node: FakeText, offset: number) { this.startContainer = node; this.startOffset = offset; }
  setEnd(node: FakeText, offset: number) { this.endContainer = node; this.endOffset = offset; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  toString() {
    const texts = descendants(page.html).filter((node): node is FakeText => node instanceof FakeText);
    const from = texts.indexOf(this.startContainer), to = texts.indexOf(this.endContainer);
    return texts.slice(from, to + 1).map((node, i) => node.data.slice(
      i === 0 ? this.startOffset : 0, from + i === to ? this.endOffset : undefined)).join("");
  }
}

class FakeHighlight extends Set<FakeRange> {
  priority = 0;
  constructor(...ranges: FakeRange[]) { super(ranges); }
}

class FakeKey extends Event {
  readonly isComposing = false;
  readonly metaKey = false;
  readonly altKey = false;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  constructor(readonly key: string, init: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
    super("keydown", { cancelable: true });
    this.ctrlKey = init.ctrlKey ?? false;
    this.shiftKey = init.shiftKey ?? false;
  }
}

const page = {
  html: new FakeElement("html"),
  body: new FakeElement("body"),
  activeElement: null as FakeElement | null,
  createElement: (tag: string) => new FakeElement(tag),
  querySelector: (selector: string) => page.html.querySelector(selector),
  querySelectorAll: (selector: string) => page.html.querySelectorAll(selector),
  createTreeWalker(root: FakeNode, show: number) {
    const nodes = descendants(root).filter(node => node instanceof FakeElement ? show & 1 : show & 4);
    let i = 0;
    return { nextNode: () => nodes[i++] ?? null };
  },
};

function h(tag: string, className: string, ...children: (FakeNode | string)[]) {
  const el = new FakeElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

type Find = {
  transcript: FakeElement;
  composer: FakeElement;
  dispose: () => void;
};

let win: EventTarget;

beforeEach(() => {
  vi.useFakeTimers();
  observers.clear();
  page.html = new FakeElement("html");
  page.body = new FakeElement("body");
  page.html.append(page.body);
  page.activeElement = page.body;
  win = Object.assign(new EventTarget(), {
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", page);
  vi.stubGlobal("Text", FakeText);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1, SHOW_TEXT: 4 });
  vi.stubGlobal("Range", FakeRange);
  vi.stubGlobal("Highlight", FakeHighlight);
  vi.stubGlobal("CSS", { highlights: new Map<string, FakeHighlight>() });
  vi.stubGlobal("MutationObserver", FakeObserver);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal("getComputedStyle", () => ({ overflowX: "visible", overflowY: "visible" }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(...messages: FakeElement[]): Find {
  const transcript = h("div", "transcript", ...messages);
  const host = h("div", "chat-find-host");
  const composer = h("textarea", "composer");
  page.body.append(host, transcript, composer);
  const dispose = attachFind(transcript as unknown as HTMLElement, host as unknown as HTMLElement, () => {});
  return { transcript, composer, dispose };
}

const user = (...children: (FakeNode | string)[]) => h("div", "msg msg-user", h("div", "msg-user-text", ...children), h("button", "", "Show more"));
const answer = (...children: (FakeNode | string)[]) => h("div", "msg-assistant", h("div", "md", ...children));

const bar = () => page.querySelector(".scoped-find");
const field = () => page.querySelector(".scoped-find input")!;
const count = () => page.querySelector(".scoped-find output")?.textContent;
const named = (label: string) => page.querySelectorAll(".scoped-find button").find(b => b.getAttribute("aria-label") === label)!;
const highlights = () => (globalThis as unknown as { CSS: { highlights: Map<string, FakeHighlight> } }).CSS.highlights;
const active = () => [...highlights().get("chat-find-active") ?? []][0];
const all = () => [...highlights().get("chat-find") ?? []].map(range => range.toString());
const press = (key: string, init?: { ctrlKey?: boolean; shiftKey?: boolean }) => win.dispatchEvent(new FakeKey(key, init));

function open() {
  press("f", { ctrlKey: true });
}
function type(text: string) {
  const input = field();
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

describe("findPattern", () => {
  const hits = (text: string, query: string, matchCase = false, wholeWord = false) =>
    [...text.matchAll(findPattern(query, { matchCase, wholeWord }))].map(hit => hit.index + ":" + hit[0]);

  it("treats the query as literal text", () => {
    expect(hits("a.b axb", "a.b")).toEqual(["0:a.b"]);
    expect(hits("x (y) [z] {1} a+b a|b ^$ c:\\d 50% $& /re/ - ?", "(y)")).toEqual(["2:(y)"]);
    for (const query of ["[z]", "{1}", "a+b", "a|b", "^$", "c:\\d", "$&", "/re/", "-", "?", "50%"]) {
      expect(hits("x (y) [z] {1} a+b a|b ^$ c:\\d 50% $& /re/ - ?", query, true, true)).toHaveLength(1);
    }
    expect(hits("aaa", ".*")).toEqual([]);
  });

  it("ignores case unless Match case is on, for accented letters too", () => {
    expect(hits("Naïve NAÏVE naïve", "naïve")).toEqual(["0:Naïve", "6:NAÏVE", "12:naïve"]);
    expect(hits("Naïve NAÏVE naïve", "naïve", true)).toEqual(["12:naïve"]);
    expect(hits("Naïve NAÏVE naïve", "NAÏVE", true)).toEqual(["6:NAÏVE"]);
    expect(hits("ReAct react REACT", "ReAct", true)).toEqual(["0:ReAct"]);
  });

  it("finds whole words between punctuation, spaces and the ends of the text", () => {
    expect(hits("cat, (cat) cat. \"cat\" cat-cat cat", "cat", false, true))
      .toEqual(["0:cat", "6:cat", "11:cat", "17:cat", "22:cat", "26:cat", "30:cat"]);
    expect(hits("cats concat scatter", "cat", false, true)).toEqual([]);
  });

  it("counts digits, underscores and accented letters as part of a word", () => {
    expect(hits("v2 v22 2v v2.1 v2_x", "v2", false, true)).toEqual(["0:v2", "10:v2"]);
    expect(hits("2026-12-27 12027", "2026", false, true)).toEqual(["0:2026"]);
    expect(hits("x_cat cat_ cat", "cat", false, true)).toEqual(["11:cat"]);
    expect(hits("café cafés caf école", "caf", false, true)).toEqual(["11:caf"]);
    expect(hits("café cafés (CAFÉ)", "café", false, true)).toEqual(["0:café", "12:CAFÉ"]);
    // Decomposed "é" is e followed by a combining mark, which continues the word.
    expect(hits("cafe\u0301 cafe", "cafe", false, true)).toEqual(["6:cafe"]);
    expect(hits("über Über überall", "über", false, true)).toEqual(["0:über", "5:Über"]);
  });

  it("only checks the edges of the query that are part of a word", () => {
    expect(hits("C++ C++x xC++", "C++", true, true)).toEqual(["0:C++", "4:C++"]);
    expect(hits("run --force, x--force --forced", "--force", false, true)).toEqual(["4:--force", "14:--force"]);
    expect(hits("big red dog, big redder dog", "big red", false, true)).toEqual(["0:big red"]);
  });
});

describe("Find in a chat", () => {
  it("keeps the old matching with both switches off", () => {
    mount(user("Cafe cafe CAFE cafes"), answer(h("p", "", "concat CAT")));
    open();
    expect(bar()).not.toBeNull();
    expect(named("Match case").getAttribute("aria-pressed")).toBe("false");
    expect(named("Whole word").getAttribute("aria-pressed")).toBe("false");
    type("cafe");
    expect(count()).toBe("1 of 4");
    type("cat");
    expect(count()).toBe("1 of 2");
    expect(all()).toEqual(["cat", "CAT"]);
  });

  it("recounts mixed case and whole words when switched, without touching the transcript", () => {
    const { transcript } = mount(user("Cafe cafe CAFE cafes"), answer(h("p", "", "A ", h("strong", "", "cafe"), " and a café.")));
    const before = transcript.textContent;
    const nodes = descendants(transcript);
    open();
    type("cafe");
    expect(count()).toBe("1 of 5");

    named("Match case").click();
    expect(named("Match case").getAttribute("aria-pressed")).toBe("true");
    expect(count()).toBe("1 of 3");
    expect(all()).toEqual(["cafe", "cafe", "cafe"]);
    expect(all()).toHaveLength(3);

    named("Whole word").click();
    expect(named("Whole word").getAttribute("aria-pressed")).toBe("true");
    expect(count()).toBe("1 of 2");

    // The active "cafe" still matches, so it stays active.
    named("Match case").click();
    expect(count()).toBe("2 of 4");
    expect(all()).toEqual(["Cafe", "cafe", "CAFE", "cafe"]);

    named("Whole word").click();
    expect(count()).toBe("2 of 5");
    expect(transcript.textContent).toBe(before);
    expect(descendants(transcript)).toEqual(nodes);
  });

  it("keeps the active match when it still matches and moves to the nearest when it does not", () => {
    mount(answer(h("p", "", "Tree tree trees tree")));
    open();
    type("tree");
    press("Enter");
    expect(count()).toBe("2 of 4");
    expect(active()!.startOffset).toBe(5);

    named("Whole word").click();
    expect(count()).toBe("2 of 3");
    expect(active()!.startOffset).toBe(5);

    press("Enter");
    expect(count()).toBe("3 of 3");
    expect(active()!.startOffset).toBe(16);

    named("Match case").click();
    expect(count()).toBe("2 of 2");
    expect(active()!.startOffset).toBe(16);
    named("Match case").click();
    named("Whole word").click();
    expect(count()).toBe("4 of 4");
    expect(active()!.startOffset).toBe(16);
  });

  it("finds a phrase across inline spans and respects word edges there", () => {
    mount(answer(h("p", "", "The ", h("strong", "", "Quick"), " ", h("em", "", "brown"), " fox"), h("p", "", h("code", "", "fox"), "trot")));
    open();
    type("quick brown");
    expect(count()).toBe("1 of 1");
    expect(active()!.toString()).toBe("Quick brown");
    expect(active()!.startContainer.data).toBe("Quick");
    expect(active()!.endContainer.data).toBe("brown");

    named("Match case").click();
    expect(count()).toBe("No matches");
    expect(highlights().has("chat-find")).toBe(false);
    expect(highlights().has("chat-find-active")).toBe(false);
    named("Match case").click();

    named("Whole word").click();
    type("quick bro");
    expect(count()).toBe("No matches");
    // Inline formatting does not split a word: "fox" runs on into "trot".
    type("fox");
    expect(count()).toBe("1 of 1");
    expect(active()!.startContainer.data).toBe(" fox");
  });

  it("recounts once text stops arriving and applies whole word to the joined text", async () => {
    const line = new FakeText("The cat");
    mount(answer(h("p", "", line)));
    open();
    type("cat");
    named("Whole word").click();
    expect(count()).toBe("1 of 1");

    for (const more of ["s and a cat", "", ", cat_x and cat", "!"]) {
      line.data += more;
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    }
    expect(count()).toBe("1 of 1");
    vi.advanceTimersByTime(90);
    expect(count()).toBe("1 of 2");
    expect(all()).toEqual(["cat", "cat"]);
    expect(active()!.startOffset).toBe(15);
    expect(line.data).toBe("The cats and a cat, cat_x and cat!");

    named("Whole word").click();
    expect(count()).toBe("2 of 4");
    expect(active()!.startOffset).toBe(15);
  });

  it("opens a collapsed message for its active match and navigates through it", () => {
    const { transcript } = mount(user("One apple. ", h("strong", "", "Apple"), " pie"), answer(h("p", "", "apples")));
    const message = transcript.querySelector(".msg-user-text")!;
    const expand = vi.fn();
    message.addEventListener("chat-find-expand", expand);
    open();
    type("apple");
    expect(count()).toBe("1 of 3");
    expect(expand).toHaveBeenCalledTimes(1);

    named("Match case").click();
    named("Whole word").click();
    expect(count()).toBe("1 of 1");
    expect(active()!.startContainer.parentElement!.closest(".msg-user-text")).toBe(message);

    named("Match case").click();
    expect(count()).toBe("1 of 2");
    press("Enter");
    expect(count()).toBe("2 of 2");
    expect(active()!.toString()).toBe("Apple");
    press("Enter", { shiftKey: true });
    expect(count()).toBe("1 of 2");
    expect(active()!.toString()).toBe("apple");
    expect(expand.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(message.textContent).toBe("One apple. Apple pie");
  });

  it("closes on Escape, removes highlights and restores focus, also from a switch", () => {
    const { composer, dispose } = mount(answer(h("p", "", "Escape ESCAPE escape")));
    composer.focus();
    open();
    expect(page.activeElement).toBe(field());
    type("escape");
    named("Match case").click();
    expect(count()).toBe("1 of 1");
    expect(highlights().size).toBe(2);

    press("Escape");
    expect(bar()).toBeNull();
    expect(highlights().size).toBe(0);
    expect(page.activeElement).toBe(composer);

    open();
    expect(field().value).toBe("");
    expect(named("Match case").getAttribute("aria-pressed")).toBe("true");
    type("ESCAPE");
    expect(count()).toBe("1 of 1");
    named("Whole word").focus();
    press("Escape");
    expect(bar()).toBeNull();
    expect(highlights().size).toBe(0);
    expect(page.activeElement).toBe(composer);
    dispose();
  });

  it("does not search an empty query when a switch changes", () => {
    mount(answer(h("p", "", "word")));
    open();
    named("Whole word").click();
    expect(count()).toBe("");
    expect(highlights().size).toBe(0);
    type("word");
    expect(count()).toBe("1 of 1");
  });
});
