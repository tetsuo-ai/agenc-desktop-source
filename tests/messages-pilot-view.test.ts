import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { ConversationView } from "../src/main/messages/conversationView.js";
import type { Answer, Inbox, MessageSpeech, MessagesApi, MessagesLink, Request, Thread } from "../src/shared/messages.js";

const cursor = vi.hoisted(() => ({ refresh: vi.fn(), stop: vi.fn() }));
vi.mock("../src/renderer/src/writingCursor.js", () => ({ drawWritingCursor: () => cursor }));
const voice = vi.hoisted(() => ({ draw: vi.fn(), capture: vi.fn() }));
vi.mock("../src/renderer/src/whisperWave.js", () => ({ WAVE_WIDTH: 64, WAVE_HEIGHT: 24, drawWhisperWave: voice.draw }));
vi.mock("../src/renderer/src/whisperCapture.js", () => ({ startWhisperCapture: voice.capture }));

// Minimal node-only surface for exercising the actual isolated renderer. No
// browser, preload or host. The test controls focus and each pending reply.
let active: Control | null;
let root: Control;
class Control {
  children: Control[] = [];
  attrs = new Map<string, string>();
  title = "";
  textContent = "";
  value = "";
  className = "";
  disabled = false;
  readOnly = false;
  hidden = false;
  onclick?: (event: { preventDefault(): void }) => void;
  oninput?: () => void;
  onblur?: () => void;
  onsubmit?: (e: { preventDefault(): void }) => void;
  onkeydown?: (e: object) => void;
  constructor(readonly tag: string) {}
  get lastElementChild() { return this.children.at(-1); }
  get childElementCount() { return this.children.length; }
  get isConnected() { return root.contains(this); }
  remove() {
    const parent = root.all().find(node=>node.children.includes(this));
    if (parent) parent.children.splice(parent.children.indexOf(this),1);
  }
  all(): Control[] { return [this, ...this.children.flatMap(x => x.all())]; }
  contains(node: Control | null) { return !!node && this.all().includes(node); }
  append(...children: Control[]) { this.children.push(...children); }
  replaceChildren(...children: Control[]) { this.children = children; }
  insertBefore(node: Control, next: Control | null) {
    node.remove();
    this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, node);
  }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  querySelector(selector: string) {
    return this.all().find(x => selector.split(", ").some(part =>
      part === x.tag || part === "." + x.className || (part === ".toggle-list" && x.className === "tool toggle-list") || (part === "textarea:enabled" && x.tag === "textarea" && !x.disabled) ||
      (part === ".compare button" && x.textContent === "Compare numbers")));
  }
  add() {} // history options
  style = {};
  showModal() {}
  close() {}
  getBoundingClientRect() { return {bottom:1,right:1}; }
  focus() { active = this; }
  select() { this.focus(); }
  typeText(value: string) { this.value = value; this.oninput?.(); }
  click() { if (!this.disabled) this.onclick?.({ preventDefault() {} }); }
  submit() { this.onsubmit?.({ preventDefault() {} }); }
  enter(extra = {}) { this.onkeydown?.({ key: "Enter", preventDefault() {}, ...extra }); }
}

const first: Thread = {
  account: "a_" + "x".repeat(22), chat: 1, unread: 0, waiting: 0,
  verified: true, safety: "123 456 789 012", changed: false, stopped: "",
  checkingDevice: false, readThrough: null, lines: [],
};
const second = { ...first, chat: 2, account: "a_" + "y".repeat(22) };
type Open = Extract<Inbox, { state: "open" }>;
function open(current: Thread | null = first, online = true, extra: Partial<Open> & ConversationView = {}): Answer {
  const inbox: Inbox = {
    state: "open", account: "a_" + "z".repeat(22), contacts: [first, second],
    current, online, history: "until-read", restored: false, ...extra,
  };
  return { ok: true, inbox };
}

function get(label: string) {
  const nodes = root.all();
  const node = nodes.find(x => x.attrs.get("aria-label") === label) ??
    nodes.find(x => x.textContent === label || x.className === label);
  if (!node) throw Error("Missing control " + label);
  return node;
}
const forms = () => root.all().filter(x => x.tag === "form");

async function mount(initial: Answer, whisper?: MessageSpeech) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.resetModules();
  root = new Control("main");
  active = null;
  let focused = true;
  let notify!: Parameters<MessagesApi["subscribe"]>[0];
  const events = new Map<string, () => void>([["visibilitychange", () => {}]]);
  const calls: (Request | MessagesLink)[] = [];
  const replies: ((value: Answer) => void)[] = [];
  const connection = vi.fn<MessagesApi["connection"]>(async ()=>true);
  const views: (number | null)[] = [];
  const messages: MessagesApi = {
    ...(whisper ? { whisper } : {}),
    connection,
    viewing(chat) { views.push(chat); },
    subscribe(callback) { notify = callback; return () => {}; },
    request(req): Promise<Answer> {
      calls.push(req);
      return new Promise(resolve => replies.push(resolve));
    },
  };
  vi.stubGlobal("document", {
    querySelector: () => root, createElement: (tag: string) => new Control(tag),
    createElementNS: (_ns: string, tag: string) => new Control(tag),
    get activeElement() { return active; }, hasFocus: () => focused, visibilityState: "visible",
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("Option", class {});
  vi.stubGlobal("window", {
    messages, setTimeout, clearTimeout,
    addEventListener(name: string, callback: () => void) { events.set(name, callback); },
  });
  async function reply(answer: Answer) {
    expect(replies).toHaveLength(1);
    replies.shift()!(answer);
    await Promise.resolve();
    await Promise.resolve();
  }
  // More than one can be open around a lock.
  async function settle(answer: Answer) {
    for (const done of replies.splice(0)) done(answer);
    await Promise.resolve();
    await Promise.resolve();
  }
  await import("../src/renderer/src/messages/index.js");
  expect(calls).toEqual([{ action: "start" }]);
  const keydown = events.get("keydown") as (e: object) => void;
  const escape = () => keydown({ key: "Escape", preventDefault() {} });
  await reply(initial);
  calls.length = 0;
  return { calls, views, reply, settle, notify, connection, escape, focus: (on: boolean) => { focused = on; }, event: (name: string) => events.get(name)!() };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("only offers the optional Messages window directly below Market", () => {
  const source = readFileSync(new URL("../src/renderer/src/components/Sidebar.tsx", import.meta.url), "utf8");
  expect(source).toMatch(/<span>Market<\/span>[^]*?<\/button>\}\s*\{window\.agenc\.openMessages && <InboxButton /);
});

it("keeps the first contact form through coalesced refreshes and invalidates a changed comparison", async () => {
  const ui = await mount(open(null));
  const peer = get("Name or account ID");
  peer.typeText(first.account);
  get("Local message history").value = "7";
  ui.event("focus");
  ui.notify("changed");
  ui.notify("changed");
  await ui.reply(open(null));
  await ui.reply(open(null));
  expect(ui.calls).toHaveLength(2);
  expect(active === peer && peer.isConnected).toBe(true);
  expect(get("Local message history").value).toBe("7");
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({ action: "open", account: first.account });
  const unverified = { ...first, verified: false };
  await ui.reply(open(unverified));
  get("Details").click();
  expect(root.all().filter(x => x.textContent === first.safety)).toHaveLength(1);
  get("Compare numbers").click();
  expect(root.all().filter(x => x.textContent === first.safety)).toHaveLength(1);
  const digits = get("Last six digits from your contact");
  expect(active === digits).toBe(true);
  digits.typeText("000000");
  const old = forms()[0];
  old.submit();
  expect(get("error").textContent).toContain("differ");
  digits.typeText("789012");
  ui.notify("changed");
  await ui.reply(open(unverified));
  expect(digits.isConnected && active === digits).toBe(true);
  ui.notify("changed");
  await ui.reply(open({ ...unverified, safety: "987 654 789 012" }));
  old.submit();
  expect(ui.calls.some(x => x.action === "verify")).toBe(false);
  expect(get("Message").disabled).toBe(false);
  get("Details").click();
  get("Compare numbers").click();
  get("Last six digits from your contact").typeText("789012");
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({ action: "verify", account: first.account, chat: 1, number: "987 654 789 012" });
});

it("retains the editor on refresh, blocks repeated or unfocused sends, and never retries a draft", async () => {
  const ui = await mount(open());
  const input = get("Message");
  input.focus();
  input.typeText("draft");
  for (const modifier of ["shiftKey", "isComposing", "repeat", "ctrlKey", "metaKey", "altKey"])
    input.enter({ [modifier]: true });
  ui.focus(false);
  input.enter();
  ui.focus(true);
  expect(ui.calls).toEqual([]);
  ui.notify("changed");
  input.enter();
  input.typeText("updated");
  await ui.reply(open(first, false));
  expect(active === input && input.isConnected).toBe(true);
  expect(ui.calls).toEqual([{ action: "show", chat: 1 }]);
  get("Queue").click();
  expect(get("Queue").disabled).toBe(true);
  input.enter();
  get("Details").click();
  get(second.account).click();
  expect(input.readOnly && input.isConnected).toBe(true);
  expect(ui.calls).toHaveLength(2);
  expect(ui.calls.at(-1)).toEqual({ action: "send", text: "updated", chat: 1, account: first.account });
  await ui.reply({ ok: false, unsent: true, error: "Waiting" });
  await ui.reply(open({ ...first, stopped: "Waiting", checkingDevice: true }));
  expect(input.disabled || input.readOnly).toBe(false);
  expect(get("Send").disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  await ui.reply(open());
  expect(input.value).toBe("updated");
  expect(input.disabled || input.readOnly).toBe(false);
  expect(ui.calls.filter(x => x.action === "send")).toHaveLength(1);
  input.enter();
  await ui.reply(open());
  expect(input.value).toBe("");
  // Send rests until there is something to send. Whisper waits in the header.
  expect([get("Send").disabled, get("Whisper mode").disabled]).toEqual([true, false]);
});

it("moves the waiting cursor into the message field once a new contact is ready", async () => {
  const waiting: Thread = { ...first, verified: false, safety: "", stopped: "Waiting for your contact’s device to be ready.", checkingDevice: true };
  const ready: Thread = { ...waiting, safety: first.safety, stopped: "", checkingDevice: false };
  const ui = await mount(open(null));
  get("Name or account ID").typeText(first.account);
  forms()[0].submit();
  await ui.reply(open(waiting));
  expect(get("Message").disabled).toBe(true);
  expect(active === root.querySelector(".lines")).toBe(true);
  await vi.advanceTimersByTimeAsync(1000);
  await ui.reply(open(ready));
  expect(get("Message").disabled).toBe(false);
  expect(active === get("Message")).toBe(true);
  // Another number for a known contact never invites writing by itself.
  active = root.querySelector(".lines")!;
  ui.notify("changed");
  await ui.reply(open({ ...ready, safety: "987 654 789 012" }));
  expect(active === get("Message")).toBe(false);
});

const checking: Thread = { ...first, stopped: "Waiting for this conversation to sync.", checkingDevice: true };
const sent = (ui: { calls: Request[] }) => ui.calls.filter(x => x.action === "send");

it("keeps the field while the other device is checked and sends a waiting Enter once", async () => {
  const ui = await mount(open());
  const input = get("Message");
  input.focus();
  input.typeText("Hi");
  ui.notify("changed");
  await ui.reply(open(checking));
  expect(active === input && input.isConnected && !input.disabled).toBe(true);
  expect(get("Send").disabled).toBe(true);
  input.typeText("Hi Lena");
  get("Send").click();
  input.enter();
  ui.notify("changed");
  await ui.reply(open(checking));
  expect(sent(ui)).toEqual([]);
  expect(input.value).toBe("Hi Lena");
  ui.notify("changed");
  await ui.reply(open());
  expect(sent(ui)).toEqual([{ action: "send", text: "Hi Lena", chat: 1, account: first.account }]);
  await ui.reply(open());
  expect(input.value).toBe("");
  ui.notify("changed");
  await ui.reply(open());
  expect(sent(ui)).toHaveLength(1);
});

it("lets a click and a search wait for a refresh instead of refusing them", async () => {
  const ui = await mount(open(null));
  ui.notify("changed");
  expect(root.attrs.has("aria-busy")).toBe(false);
  get("Message settings").click();
  expect(ui.calls).toEqual([{ action: "show", chat: null }]);
  await ui.reply(open(null));
  expect(ui.calls.at(-1)).toEqual({ action: "privacy" });
  await ui.reply(open(null));
  get("Name or account ID").typeText("Lena_2112");
  ui.notify("changed");
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: null });
  await ui.reply(open(null));
  expect(ui.calls.at(-1)).toEqual({ action: "open", account: "Lena_2112" });
});

it("keeps the ID visible above Copy contact and reports the result in Message settings", async () => {
  const ui = await mount(open(null));
  get("Message settings").click();
  await ui.reply(open(null));
  const own = get("own");
  const account = get("a_" + "z".repeat(22));
  expect(account.className).toBe("account");
  expect(own.children).toContain(account);
  expect(own.children.indexOf(get("Copy contact"))).toBeGreaterThan(own.children.indexOf(account));
  get("Copy contact").click();
  expect(ui.calls.at(-1)).toEqual({ action: "copy" });
  await ui.reply(open(null, true, { notice: "Contact copied." }));
  expect(get("Contact copied.")).toBeTruthy();
  expect(get("account-settings").hidden).toBe(false);
  get("Copy contact").click();
  const error = "This version of Messages cannot check contacts. Update AgenC and try again.";
  await ui.reply({ ok: false, error });
  expect(get(error)).toBeTruthy();
  expect(ui.calls.filter(call => call.action === "copy")).toHaveLength(2);
});

it("shows on the page of a new conversation what to give to others, right below what to paste, and copies it with one press", async () => {
  const ui = await mount(open(null, true, { ownName: "nora_3012" }));
  const give = get("Copy your contact"), shown = () => give.children[0].textContent;
  expect(shown()).toBe("agenc.ag/chat#nora_3012…");
  const names = forms()[0].children.map(child => child.className);
  expect(names.indexOf("setup-field own-contact")).toBeGreaterThan(names.indexOf("setup-field"));
  expect(names.indexOf("setup-field own-contact")).toBe(names.indexOf("setup-submit") - 1);
  give.click();
  expect(ui.calls.at(-1)).toEqual({ action: "copy" });
  await ui.reply(open(null, true, { ownName: "nora_3012", notice: "Contact copied." }));
  expect(shown()).toBe("Contact copied.");
  await vi.advanceTimersByTimeAsync(2600);
  expect(shown()).toBe("agenc.ag/chat#nora_3012…");
  // Nothing was copied: the page says why, and the row says nothing else.
  give.click();
  await ui.reply({ ok: false, error: "Unlock Messages first." });
  expect(get("Unlock Messages first.")).toBeTruthy();
  expect(shown()).toBe("agenc.ag/chat#nora_3012…");
});

it("has the row of the own contact before the server confirmed the name, and then the name in the same place", async () => {
  const ui = await mount(open(null));
  const give = get("Copy your contact");
  expect(give.children[0].textContent).toBe("Copy your contact");
  ui.notify("changed");
  await ui.reply(open(null, true, { ownName: "nora_3012" }));
  expect(get("Copy your contact")).toBe(give);
  expect(give.children[0].textContent).toBe("agenc.ag/chat#nora_3012…");
});

it.each(["New conversation", "Account and privacy"])("keeps Copy contact on the connection line in %s", async page => {
  const ui = await mount(open(null));
  if (page === "New conversation") get("Message settings").click();
  else ui.notify("settings");
  await ui.reply(open(null));
  const line = get("Connected");
  const copy = get("Copy contact");
  copy.click();
  const progress = get("status").textContent;
  await ui.reply(open(null, true, { notice: "Contact copied." }));
  expect(get("error").textContent).toBe("");
  expect(progress).toBe("");
  expect(get("Contact copied.")).toBe(line);
  expect(line.className).toBe("copied");
  expect(line.getAttribute("role")).toBe("status");
  await vi.advanceTimersByTimeAsync(3000);
  expect(get("Connected")).toBe(line);
  copy.click();
  await ui.reply(open(null, true, { notice: "Contact copied." }));
  ui.notify({ connection: "blocked" });
  expect(get("Offline")).toBe(line);
  copy.click();
  await ui.reply({ ok: false, error: "Could not copy." });
  expect(get("error").textContent).toBe("Could not copy.");
});

it("copies the own contact from the head of the conversations, and the button says that it did", async () => {
  const ui = await mount(open());
  const give = get("Copy my contact");
  const drawn = () => give.children.map(icon => icon.children[0].getAttribute("d"));
  const copyIcon = drawn();
  give.click();
  expect(ui.calls.at(-1)).toEqual({ action: "copy" });
  await ui.reply(open(first, true, { notice: "Contact copied." }));
  expect(get("status").textContent).toBe("Contact copied.");
  expect([give.title, give.getAttribute("data-done")]).toEqual(["Copied", "true"]);
  expect(drawn()).not.toEqual(copyIcon);
  // The conversation stays open.
  expect(get("Message")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(3000);
  expect([give.title, give.getAttribute("data-done")]).toEqual(["Copy my contact", "false"]);
  expect(drawn()).toEqual(copyIcon);
  // A refusal says why, and no check mark claims a copy.
  give.click();
  await ui.reply({ ok: false, error: "Could not copy." });
  expect(get("error").textContent).toBe("Could not copy.");
  expect(give.getAttribute("data-done")).toBe("false");
});

it("never lets a waiting click act on another conversation", async () => {
  const ui = await mount(open());
  get("Details").click();
  ui.notify("changed");
  get("Block").click();
  await ui.reply(open(second));
  expect(ui.calls.filter(x => x.action === "block")).toEqual([]);
});

it("sends the first line once when the check of a new conversation starts after Enter", async () => {
  const ui = await mount(open());
  const input = get("Message");
  input.focus();
  input.typeText("Hi Lena");
  input.enter();
  expect(sent(ui)).toHaveLength(1);
  await ui.reply({ ok: false, unsent: true, checkingDevice: true, error: checking.stopped });
  expect(input.value).toBe("Hi Lena");
  await ui.reply(open(checking));
  expect(sent(ui)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  await ui.reply(open());
  expect(sent(ui)).toHaveLength(2);
  // A second refusal is shown and waits for the person.
  await ui.reply({ ok: false, unsent: true, checkingDevice: true, error: checking.stopped });
  await ui.reply(open());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sent(ui)).toHaveLength(2);
  expect(input.value).toBe("Hi Lena");
  expect(get("Not sent. Your draft is still here. " + checking.stopped)).toBeTruthy();
  input.enter();
  await ui.reply(open());
  expect(sent(ui)).toHaveLength(3);
  expect(input.value).toBe("");
});

it.each(["an edit", "another safety number", "a lost connection", "losing the focus", "lock"])("never sends a waiting Enter after %s", async reason => {
  const ui = await mount(open());
  const input = get("Message");
  input.focus();
  input.typeText("Hi Lena");
  ui.notify("changed");
  await ui.reply(open(checking));
  input.enter();
  if (reason === "an edit") input.typeText("Hi Lena, wait");
  if (reason === "losing the focus") ui.focus(false);
  ui.notify("changed");
  if (reason === "lock") ui.notify("lock");
  await ui.reply(reason === "another safety number" ? open({ ...first, safety: "987 654 789 012", changed: true, verified: false })
    : open(first, reason !== "a lost connection"));
  ui.focus(true);
  if (reason !== "lock") {
    ui.notify("changed");
    await ui.reply(reason === "another safety number" ? open({ ...first, safety: "987 654 789 012", verified: false }) : open());
    if (reason !== "another safety number") expect(input.value).toBe(reason === "an edit" ? "Hi Lena, wait" : "Hi Lena");
  }
  expect(sent(ui)).toEqual([]);
});

it("rejects oversized UTF-8 input and discards a pending send on lock", async () => {
  const ui = await mount(open());
  const input = get("Message");
  input.typeText("é".repeat(8193));
  input.enter();
  expect(get("error").textContent).toContain("16,384");
  expect(ui.calls).toEqual([]);
  input.typeText("é".repeat(8192));
  input.enter();
  ui.notify("changed");
  ui.notify("lock");
  await ui.reply(open());
  expect(root.className).toBe("locked");
  expect(input.isConnected).toBe(false);
  expect(ui.calls.map(x => x.action)).toEqual(["send"]);
});

it.each(["a conversation", "a new conversation", "opening another conversation"])("says nothing when the computer was locked during %s", async where => {
  const ui = await mount(open(where === "a new conversation" ? null : first));
  if (where === "a conversation") get("Message").typeText("not sent yet");
  if (where === "opening another conversation") get(second.account).click();
  ui.notify("lock");
  expect(get("error").textContent).toBe("");
  // It opens again by itself. Nothing tells the person about it.
  ui.notify("changed");
  expect(ui.calls.at(-1)).toEqual({ action: "start" });
  for (let i = 0; i < 3; i++) await ui.settle(open(where === "a new conversation" ? null : first));
  expect(root.className).not.toBe("locked");
  expect(get("error").textContent).toBe("");
  if (where === "a conversation") expect(get("Message").value).toBe("not sent yet");
});

it.each(["no answer yet", "an unclear answer"])("warns about a message with %s when Messages closes", async state => {
  const ui = await mount(open());
  get("Message").typeText("Hi Lena");
  get("Send").click();
  if (state === "an unclear answer") {
    await ui.reply({ ok: false, error: "Unknown" });
    await ui.reply({ ok: false, error: "Unavailable" });
  }
  ui.notify("lock");
  const words = "Your last message may not have been sent. Check the conversation before sending it again.";
  expect(get("error").textContent).toBe(words);
  ui.notify("changed");
  for (let i = 0; i < 3; i++) await ui.settle(open());
  expect(get("error").textContent).toBe(words);
  expect(sent(ui)).toHaveLength(1);
});

it("asks to check another press that got no answer", async () => {
  const ui = await mount(open({ ...first, request: true }));
  get("Accept").click();
  expect(ui.calls.at(-1)).toMatchObject({ action: "answer" });
  ui.notify("lock");
  expect(get("error").textContent).toBe("Messages closed before the answer came. Check whether it worked.");
});

it("preserves a draft in Details but never carries it to another contact or back", async () => {
  const ui = await mount(open());
  get("Message").typeText("for first only");
  get("Details").click();
  get("Back").click();
  expect(get("Message").value).toBe("for first only");
  get(second.account).click();
  await ui.reply(open(second));
  expect(get("Message").value).toBe("");
  get(first.account).click();
  await ui.reply(open());
  expect(get("Message").value).toBe("");
});

it("isolates unconfirmed delivery by contact even if the follow-up refresh fails", async () => {
  const ui = await mount(open());
  get("Message").typeText("one");
  get("Send").click();
  await ui.reply({ ok: false, error: "Unknown" });
  await ui.reply({ ok: false, error: "Unavailable" });
  expect(get("I checked the conversation").isConnected).toBe(true);
  get(second.account).click();
  await ui.reply(open(second));
  expect(get("Message").value).toBe("");
  get("Message").typeText("two");
  get(first.account).click();
  await ui.reply(open());
  get("I checked the conversation").click();
  expect(get("Message").value).toBe("");
  expect(ui.calls.filter(x => x.action === "send")).toHaveLength(1);
});

it("keeps messages literal, binds read to the displayed page and clears a draft on identity change", async () => {
  const text = "<b>literal</b> https://example.invalid/";
  const thread: Thread = { ...first, unread: 1, readThrough: 12, lines: [
    { id: 12, state: "received", text, mine: false, time: "" },
  ] };
  const ui = await mount(open(thread));
  expect(get(text).children).toHaveLength(0);
  const mark = get("Mark read and delete through this line");
  ui.focus(false);
  mark.click();
  ui.focus(true);
  get("Message").typeText("private");
  ui.notify("changed");
  await ui.reply(open({ ...thread, changed: true, verified: false, readThrough: null }));
  mark.click();
  expect(ui.calls).toEqual([{ action: "show", chat: 1 }]);
  expect(get("Message").value).toBe("");
  expect(get("Message").disabled).toBe(true);
  expect(root.all().some(x => x.textContent === "Compare numbers")).toBe(false);
});

it("bounds readiness refreshes and ignores late replies after lock", async () => {
  const waiting = open({ ...first, stopped: "Starting", checkingDevice: true });
  const ui = await mount(waiting);
  for (const delay of [1000, 2000, 4000, 8000]) {
    await vi.advanceTimersByTimeAsync(delay);
    await ui.reply(waiting);
  }
  await vi.advanceTimersByTimeAsync(60000);
  expect(ui.calls.map(x => x.action)).toEqual(["show", "show", "show", "show"]);
  get("Check again").click();
  ui.notify("lock");
  await ui.reply(open());
  expect(root.className).toBe("locked");
  expect(root.attrs.has("aria-busy")).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("asks only for a name, with one guarded submission and no clear credentials", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  expect(get("Choose a name so people can find you. Your account and your messages stay on this computer. Nobody can reset it for you.")).toBeTruthy();
  expect(root.all().some(n => n.textContent.includes("Touch ID"))).toBe(false);
  expect(root.all().filter(n => n.tag === "input")).toHaveLength(1);
  expect(get("Set up Messages")).toBeTruthy();
  const details = get("setup-details");
  const help = get("About usernames and account recovery");
  expect(details.hidden).toBe(true);
  help.click();
  expect(help.getAttribute("aria-expanded")).toBe("true");
  expect(details.hidden).toBe(false);
  help.onkeydown?.({key:"Escape"});
  expect(details.hidden).toBe(true);
  // The only drawing is the mark that waits under the form, and nothing is on its way yet.
  const moving = get("connecting");
  expect(moving.hidden).toBe(true);
  expect(root.all().filter(n => n.tag === "svg" && !moving.contains(n))).toEqual([]);
  expect(active).toBe(get("Username"));
  expect(get("Create account").disabled).toBe(true);
  get("Username").typeText("  test_user  ");
  expect(get("Create account").disabled).toBe(false);
  forms()[0].submit();
  forms()[0].submit();
  expect(ui.calls).toEqual([{ action:"signup", name:"test_user", history:"forever" }]);
  expect(get("setup-submit").children).toContain(get("status"));
  expect(get("status").textContent).toBe("Please wait…");
  await ui.reply(open(null));
  expect(root.className).toBe("open");
});
it("keeps the setup choices when checking recovery and submits the selected history once", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  get("Username").typeText("example_name");
  get("Local message history").value = "7";
  get("Use existing account").click();
  expect(get("Username").value).toBe("");
  get("Username").typeText("different_name");
  get("Sign-in code").typeText("only_a_fixture");
  get("Back").click();
  expect(get("Username").value).toBe("example_name");
  expect(get("Local message history").value).toBe("7");
  expect(root.all().filter(n => n.tag === "input")).toHaveLength(1);
  forms()[0].submit();
  forms()[0].submit();
  expect(get("Local message history").disabled).toBe(true);
  expect(ui.calls).toEqual([{ action:"signup", name:"example_name", history:"7" }]);
  await ui.reply({ok:false, error:"Choose another name."});
  expect(get("Local message history").disabled).toBe(false);
  expect(get("Local message history").value).toBe("7");
});

it("keeps the typed name and the selected history if a username is already taken", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  get("Username").typeText("test_user");
  get("Local message history").value = "until-read";
  forms()[0].submit();
  await ui.reply({ok:true,inbox:{state:"locked",mode:"new",notice:"Name taken."}});
  expect(get("error").textContent).toBe("Name taken.");
  expect(get("Local message history").value).toBe("until-read");
  expect(get("Username").value).toBe("test_user");
  expect(get("Create account").disabled).toBeFalsy();
  // The refusal belongs to this page. Neither the restore page nor the way back shows it.
  get("Use existing account").click();
  expect(get("Restore Messages")).toBeTruthy();
  expect(get("error").textContent).toBe("");
  expect(get("Username").value).toBe("");
  get("Back").click();
  expect(get("error").textContent).toBe("");
  expect(get("Username").value).toBe("test_user");
  expect(get("Local message history").value).toBe("until-read");
  expect(ui.calls).toHaveLength(1);
});

it("checks existing state instead of repeating an uncertain signup", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"saved",notice:"Check this profile."}});
  expect(get("Unlock on this computer to reconnect and receive message notifications.")).toBeTruthy();
  expect(get("error").textContent).toBe("Check this profile.");
  forms()[0].submit();
  expect(ui.calls).toEqual([{action:"resume"}]);
  await ui.reply(open(null));
  expect(get("Name or account ID")).toBeTruthy();
});

const macUnlock = "Unlock with Touch ID or your Mac’s password to reconnect and receive message notifications.";

it.each(["restart", "Lock"])("shows the Mac unlock instructions after %s and offers another try after cancellation", async how => {
  const saved = { ok: true, inbox: { state: "locked", mode: "saved", touchID: true } } as const;
  const ui = await mount(how === "restart" ? saved : open(first, true, { touchID: true }));
  if (how === "Lock") {
    get("Lock").click();
    expect(root.className).toBe("locked");
    const words = get(macUnlock), button = get("Unlock Messages");
    ui.notify("lock");
    expect(get("Unlock Messages")).toBe(button);
    await ui.reply(saved);
    expect(get(macUnlock)).toBe(words);
    expect(get("Unlock Messages")).toBe(button);
  }
  expect(get(macUnlock)).toBeTruthy();
  forms()[0].submit();
  forms()[0].submit();
  expect(ui.calls.filter(request => request.action === "resume")).toHaveLength(1);
  await ui.reply({ ok: false, error: "Messages stayed locked." });
  expect(get("error").textContent).toBe("Messages stayed locked.");
  expect(get("Unlock Messages").disabled).toBe(false);
  forms()[0].submit();
  await ui.reply(open());
  expect(get("Message").isConnected).toBe(true);
});

it.each(["same", "unsaved", "new capability"])("keeps the first Unlock button unless the Mac instructions change (%s)", async why => {
  const ui = await mount(open(first, true, { touchID: false }));
  get("Lock").click();
  const plain = "Unlock on this computer to reconnect and receive message notifications.";
  const words = get(plain), button = get("Unlock Messages");
  ui.notify("lock");
  const notice = why === "unsaved" ? "Locked for this session. Could not save the lock for next start." : "";
  await ui.reply({ ok: true, inbox: { state: "locked", mode: "saved", touchID: why === "new capability", notice } });
  if (why === "new capability") expect(get(macUnlock)).toBeTruthy();
  else {
    expect(get(plain)).toBe(words);
    expect(get("Unlock Messages")).toBe(button);
  }
  expect(get("error").textContent).toBe(notice);
});

it.each(["settings", "new conversation"])("keeps the sign-in notice beside the button in %s after focus returns", async where => {
  const view = open(null, true, { managed: true, canReveal: true });
  const ui = await mount(view);
  if (where === "settings") ui.notify("settings");
  else get("Message settings").click();
  await ui.reply(view);
  const button = get("Show my sign-in for another computer");
  button.click();
  ui.event("focus");
  await ui.reply({ ok: false, error: "Sign-in code stayed hidden." });
  await ui.reply(view);
  expect(get("error").textContent).toBe("Sign-in code stayed hidden.");
  expect(get("account-settings").contains(get("error"))).toBe(true);
  expect(root.getAttribute("aria-busy")).toBeUndefined();
  button.click();
  expect(ui.calls.filter(request => request.action === "reveal")).toHaveLength(2);
});

it("reports an interrupted reveal on the locked page and ignores the old reply", async () => {
  const view = open(null, true, { managed: true, canReveal: true });
  const ui = await mount(view);
  ui.notify("settings");
  await ui.reply(view);
  get("Show my sign-in for another computer").click();
  ui.notify("lock");
  await ui.reply(view);
  expect(root.className).toBe("locked");
  expect(get("error").textContent).toBe("Sign-in code stayed hidden.");
  ui.notify("changed");
  await ui.reply({ ok: true, inbox: { state: "locked", mode: "saved" } });
  expect(get("error").textContent).toBe("Sign-in code stayed hidden.");
  expect(get("Unlock Messages").disabled).toBe(false);
});

it("keeps the sign-in notice when returning through the settings shortcut", async () => {
  const view = open(null, true, { managed: true, canReveal: true });
  const ui = await mount(view);
  get("Message settings").click();
  await ui.reply(view);
  get("Show my sign-in for another computer").click();
  ui.notify("settings");
  await ui.reply({ ok: false, error: "Sign-in code stayed hidden." });
  await ui.reply(view);
  expect(get("error").textContent).toBe("Sign-in code stayed hidden.");
  get("Show my sign-in for another computer").click();
  expect(ui.calls.at(-1)).toEqual({ action: "reveal" });
});

it("shows a first-message warning and no editor until the request is answered", async () => {
  const stranger = {...first, verified:false, name:"river", request:true};
  const ui = await mount(open(stranger));
  expect(root.all().some(e=>e.tag==="textarea")).toBe(false);
  expect(get("AgenC never asks for passwords or recovery codes in Messages.")).toBeTruthy();
  get("Accept").click();
  expect(ui.calls).toEqual([{action:"answer",chat:first.chat,account:first.account}]);
  await ui.reply(open({...stranger,request:false}));
  expect(get("Message").disabled).toBe(false);
  expect(get("Encrypted · Not compared yet")).toBeTruthy();
});

it("keeps the words typed to somebody who writes first, and gives them back after Accept", async () => {
  const ui = await mount(open());
  get("Message").typeText("I wanted to ask you something");
  ui.notify("changed");
  await ui.reply(open({ ...first, request: true }));
  expect(root.all().some(e => e.tag === "textarea")).toBe(false);
  get("Accept").click();
  await ui.reply(open({ ...first, request: false }));
  expect(get("Message").value).toBe("I wanted to ask you something");
  // Nothing went out by itself, and nobody else gets these words.
  expect(ui.calls.some(call => call.action === "send")).toBe(false);
  ui.notify("changed");
  await ui.reply(open({ ...first, request: true }));
  ui.notify("changed");
  await ui.reply(open(second));
  expect(get("Message").value).toBe("");
});

it("adds just one overflow note when the open request refreshes and removes it on Accept", async () => {
  const guest = { ...first, verified:false, request:true };
  const ui = await mount(open(guest));
  const notices = () => root.all().filter(x => x.textContent === "More messages were not kept.");
  expect(notices()).toHaveLength(0);
  for (let i = 0; i < 2; i++) {
    ui.notify("changed");
    await ui.reply(open({ ...guest, trimmed:true }));
    expect(notices()).toHaveLength(1);
  }
  get("Accept").click();
  await ui.reply(open({ ...guest,request:false }));
  expect(notices()).toHaveLength(0);
});

it.each(["request", "details"])("asks the native host once to block from %s", async (source) => {
  const thread = source === "request" ? { ...first, request: true, verified: false } : first;
  const ui = await mount(open(thread));
  if (source === "details") get("Details").click();
  const control = get("Block");
  ui.focus(false);
  control.click();
  expect(ui.calls).toEqual([]);
  ui.focus(true);
  control.click();
  control.click();
  expect(ui.calls).toEqual([{ action: "block", chat: first.chat, account: first.account }]);
  await ui.reply(open(null, true, { contacts: [], blocked: [{ account: first.account }], notice: "Contact blocked. One message had already left." }));
  expect(get("error").textContent).toBe("Contact blocked. One message had already left.");
  expect(get("error").getAttribute("data-quiet")).toBe("");
  get("Unblock " + first.account).click();
  await ui.reply({ ok: false, error: "Try again." } as never);
  expect(get("error").textContent).toBe("Try again.");
  expect(get("error").getAttribute("data-quiet")).not.toBe("");
});

it("discards a stale block control when the contact identity changes", async () => {
  const ui = await mount(open());
  get("Details").click();
  const confirm = get("Block");
  ui.notify("changed");
  await ui.reply(open({ ...first, changed: true, verified: false }));
  confirm.click();
  expect(ui.calls).toEqual([{ action: "show", chat: first.chat }]);
});

it("updates blocked people without conversations or losing a search, and only unblocks the selected ID", async () => {
  const blocked = [{ account: first.account, name: "river" }, { account: second.account }];
  const ui = await mount(open(null, true, { contacts: [], blocked }));
  expect(get("No conversations yet")).toBeTruthy();
  expect(get("Blocked contacts")).toBeTruthy();
  expect(get("river").className).toBe("display-name");
  expect(get(second.account).className).toBe("account");
  const peer = get("Name or account ID");
  peer.typeText("other");
  const old = get("Unblock " + first.account);
  ui.notify("changed");
  await ui.reply(open(null, true, { contacts: [], blocked: blocked.slice(1) }));
  old.click();
  get("Unblock " + second.account).click();
  await ui.reply(open(null, true, { contacts: [], blocked: [] }));
  expect(get("Name or account ID") === peer && peer.value === "other").toBe(true);
  expect(root.all().some(x => x.textContent === "Unblock")).toBe(false);
  expect(ui.calls).toEqual([{ action: "show", chat: null }, { action: "unblock", account: second.account }]);
});

it("offers Unblock for the resolved ID only while the matching search is displayed", async () => {
  const ui = await mount(open(null));
  const peer = get("Name or account ID");
  const blocked = { ok: false, error: "This person is blocked.", blockedAccount: second.account } as const;
  peer.typeText("river");
  forms()[0].submit();
  peer.typeText("other");
  await ui.reply(blocked);
  expect(root.all().some(x => x.textContent === "Unblock")).toBe(false);
  forms()[0].submit();
  await ui.reply({ ok: false, error: blocked.error });
  expect(root.all().some(x => x.textContent === "Unblock")).toBe(false);
  peer.typeText("river");
  forms()[0].submit();
  await ui.reply(blocked);
  const stale = get("Unblock");
  peer.typeText(" river ");
  stale.click();
  expect(ui.calls.every(x => x.action === "open")).toBe(true);
  forms()[0].submit();
  await ui.reply(blocked);
  expect(get(blocked.error)).toBeTruthy();
  get("Unblock").click();
  await ui.reply(open(null));
  expect(ui.calls.slice(3)).toEqual([
    { action: "open", account: "river" }, { action: "unblock", account: second.account },
  ]);
  expect(root.all().some(x => x.textContent === "Unblock")).toBe(false);
  expect(peer.isConnected).toBe(true);
});

it("keeps a failed unblock available and never selects or reads a restored conversation automatically", async () => {
  const ui = await mount(open(null, true, { contacts: [], blocked: [{ account: first.account }] }));
  get("Unblock").click();
  await ui.reply({ ok: false, error: "Try again." });
  expect(get("error").textContent).toBe("Try again.");
  get("Unblock").click();
  await ui.reply(open({ ...first, unread: 1, readThrough: 12 }, true, { history: "30" }));
  expect(root.all().some(x => x.tag === "textarea" || x.className === "lines")).toBe(false);
  ui.event("focus");
  expect(ui.calls).toEqual([
    { action: "unblock", account: first.account },
    { action: "unblock", account: first.account },
    { action: "show", chat: null },
  ]);
});

it("keeps account controls under New conversation and out of contact details", async () => {
  const ui = await mount(open(first, true, { managed: true, canReveal: true, blocked: [{ account: second.account }] }));
  get("Message").typeText("still writing");
  get("Details").click();
  expect(get("Contact details")).toBeTruthy();
  expect(root.all().filter(x => x.textContent === first.safety)).toHaveLength(1);
  for (const text of ["Delete my account…", "Local history", "Find this account", "Blocked contacts", "Unblock"]) {
    expect(root.all().some(x => x.textContent === text)).toBe(false);
  }
  get("New conversation").click();
  expect(get("Name or account ID")).toBeTruthy();
  expect(get("Local message history")).toBeTruthy();
  expect(root.all().some(x => x.textContent === first.safety)).toBe(false);
  expect(get("Show my sign-in for another computer")).toBeTruthy();
  expect(root.all().some(x => x.textContent.includes("Touch ID"))).toBe(true);
  expect(get("Delete my account…")).toBeTruthy();
  expect(root.all().some(x => x.textContent === "Delete conversation")).toBe(false);
  get("Unblock").click();
  await ui.reply(open(first, true, { managed: true }));
  expect(ui.calls).toEqual([{ action: "unblock", account: second.account }]);
  get("Back").click();
  expect(get("Message").value).toBe("still writing");
});

it("marks a retained page read only at its end while visible and focused", async () => {
  const thread={...first,unread:2,readThrough:52};
  const a=open(thread);
  if (!a.ok || a.inbox.state!=="open") throw new Error();
  a.inbox.history="forever";
  const ui=await mount(a);
  const lines=get("lines") as Control & {onscroll:()=>void;scrollTop:number};
  Object.assign(lines,{clientHeight:100,scrollHeight:300,scrollTop:0});
  lines.onscroll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(ui.calls).toHaveLength(0);
  lines.scrollTop=200;
  lines.onscroll();
  ui.focus(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(ui.calls).toHaveLength(0);
  ui.focus(true);
  lines.onscroll();
  await vi.advanceTimersByTimeAsync(1000);
  expect(ui.calls).toEqual([{action:"read",chat:1,through:52}]);
});

it("updates a visible background chat without moving focus or reading, then catches up on focus", async () => {
  const retained = (through: number) => open({
    ...first, unread: 1, readThrough: through,
    lines: [{ id: through, text: "line " + through, state: "received", time: "", mine: false }],
  }, true, { history: "forever" });
  const ui = await mount(retained(10));
  const editor = get("Message");
  editor.typeText("my draft");
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  get(first.account).focus();
  const focus = vi.spyOn(Control.prototype, "focus");
  ui.focus(false);
  ui.notify("changed");
  await ui.reply(retained(11));
  expect(get("line 11")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1500);
  expect(focus).not.toHaveBeenCalled();
  expect(ui.calls).toEqual([{ action: "show", chat: first.chat }]);
  ui.focus(true);
  ui.event("focus");
  await ui.reply(retained(12));
  await vi.advanceTimersByTimeAsync(849);
  expect(ui.calls.map(x => x.action)).toEqual(["show", "show"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: first.chat, through: 12 });
  await ui.reply(open(first, true, { history: "forever" }));
  expect(editor.isConnected && editor.value === "my draft").toBe(true);
});

it("rechecks a retained read boundary after losing focus during a read", async () => {
  const retained = open({ ...first, unread: 1, readThrough: 15 }, true, { history: "7" });
  const ui = await mount(retained);
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  await vi.advanceTimersByTimeAsync(850);
  ui.focus(false);
  await ui.reply({ ok: false, error: "Focus required." });
  await vi.advanceTimersByTimeAsync(2000);
  expect(ui.calls.map(x => x.action)).toEqual(["read"]);
  ui.focus(true);
  ui.event("focus");
  await ui.reply(retained);
  await vi.advanceTimersByTimeAsync(850);
  expect(ui.calls.map(x => x.action)).toEqual(["read", "show", "read"]);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: first.chat, through: 15 });
});

it("says that it is working while an account is deleted, and nothing after a refusal", async () => {
  const ui = await mount(open(null, true, {managed: true}));
  const working = () => root.all().filter(x => x.className === "" && x.textContent === "Please wait…");
  expect(working()).toHaveLength(0);
  get("Delete my account…").click();
  expect(working()).toHaveLength(1);
  await ui.reply({ ok: false, error: "The account was not deleted." });
  expect(working()).toHaveLength(0);
  expect(get("error").textContent).toBe("The account was not deleted.");
  // Right at the button, not above the settings where it would push them down.
  expect(get("account-settings").contains(get("error"))).toBe(true);
});

it("shows the deletion receipt after the helper locks the previous session", async () => {
  const ui = await mount(open(null, true, {managed: true}));
  get("Delete my account…").click();
  expect(ui.calls).toEqual([{ action:"delete", account:"a_" + "z".repeat(22) }]);
  ui.notify("lock");
  expect(root.className).toBe("locked");
  await ui.reply({ok:true,inbox:{state:"locked",mode:"new",notice:"Account deleted."}});
  expect(get("Set up Messages")).toBeTruthy();
  expect(get("error").textContent).toBe("Account deleted.");
  expect(get("error").getAttribute("data-quiet")).toBe("");
  expect(ui.calls).toHaveLength(1);
});

it.each(["second lock", "open reply", "wrong mode"])("keeps the session locked after deletion on %s", async reason => {
  const ui = await mount(open(null, true, {managed:true}));
  get("Delete my account…").click();
  ui.notify("lock");
  if (reason === "second lock") ui.notify("lock");
  await ui.reply(reason === "open reply" ? open() :
    {ok:true,inbox:{state:"locked",mode:reason === "wrong mode" ? "recover" : "new",notice:"Account deleted."}});
  expect(root.className).toBe("locked");
  expect(root.all().some(n => n.textContent === "Account deleted." || n.tag === "input")).toBe(false);
  expect(ui.calls).toHaveLength(1);
});

it("keeps the review status visible at signup and beside a verified contact", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  const notice = "Messages are encrypted from your computer to theirs. The encryption is new and nobody outside has reviewed it yet.";
  const signupNotice = get(notice);
  expect(forms()[0].children.indexOf(signupNotice)).toBe(1);
  expect(signupNotice.hidden).toBeFalsy();
  get("Username").typeText("test_user");
  forms()[0].submit();
  await ui.reply(open());
  get("Details").click();
  expect(get(notice).className).toBe("encryption-notice");
});

it("retains the original history on an interrupted signup and waits for Finish setup", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  get("Username").typeText("test_user");
  get("Local message history").value = "until-read";
  forms()[0].submit();
  await ui.reply({ok:true,inbox:{state:"locked",mode:"retry",pendingName:"test_user"}});
  expect(get("Username").value).toBe("test_user");
  expect(get("Local message history").value).toBe("until-read");
  expect(ui.calls).toHaveLength(1);
  forms()[0].submit();
  expect(ui.calls[1]).toEqual({action:"signup", name:"test_user",history:"until-read"});
});

it("sends once after a refresh, preserving the editor, focus and a coalesced update", async () => {
  const ui = await mount(open());
  const input = get("Message");
  input.focus();
  input.typeText("hello");
  ui.notify("changed");
  input.enter();
  input.enter();
  ui.notify("changed");
  expect(get("error").textContent).toBe("");
  expect(ui.calls.map(x => x.action)).toEqual(["show"]);
  await ui.reply(open());
  expect(active === input && input.isConnected && input.readOnly).toBe(true);
  expect(input.value).toBe("hello");
  expect(ui.calls.at(-1)).toEqual({ action: "send", text: "hello", chat: 1, account: first.account });
  await ui.reply(open());
  await ui.reply(open());
  expect(ui.calls.map(x => x.action)).toEqual(["show", "send", "show"]);
  expect(input.value).toBe("");
});

it.each([
  ["account", open(first, true, { account: second.account })],
  ["chat", open(second)],
  ["recipient", open({ ...first, account: second.account })],
  ["safety number", open({ ...first, safety: "900 123" })],
  ["connectivity", open(first, false)],
  ["stopped", open({ ...first, stopped: "Paused" })],
] as const)("cancels a waiting send on changed %s and keeps the draft with its original participants", async (_, next) => {
  const ui = await mount(open());
  get("Message").typeText("private");
  ui.notify("changed");
  get("Message").enter();
  await ui.reply(next);
  expect(ui.calls.map(x => x.action)).toEqual(["show"]);
  expect(get("error").textContent).toContain("Not sent");
  if (next.ok && next.inbox.state === "open" &&
      (next.inbox.account === second.account || next.inbox.current?.account === second.account)) {
    expect(get("Message").value).toBe("");
  }
  ui.notify("changed");
  await ui.reply(open());
  expect(get("Message").value).toBe("private");
  expect(ui.calls.map(x => x.action)).toEqual(["show", "show"]);
});

it("drops a pending Enter on lock, even if the old refresh succeeds", async () => {
  const ui = await mount(open());
  get("Message").typeText("private");
  ui.notify("changed");
  get("Message").enter();
  ui.notify("lock");
  await ui.reply(open());
  expect(ui.calls.map(x => x.action)).toEqual(["show"]);
  expect(root.all().some(x => x.value === "private")).toBe(false);
});

it("silently gets a new boundary after a refused automatic read and waits for it before sending", async () => {
  const ui = await mount(open({ ...first, unread: 1, readThrough: 15 }, true, { history: "7" }));
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  await vi.advanceTimersByTimeAsync(850);
  get("Message").typeText("next");
  get("Message").enter();
  await ui.reply({ ok: false, error: "Messages could not verify this request." });
  expect(get("error").textContent).toBe("");
  expect(ui.calls.map(x => x.action)).toEqual(["read", "show"]);
  await ui.reply(open({ ...first, unread: 2, readThrough: 16 }, true, { history: "7" }));
  expect(ui.calls.map(x => x.action)).toEqual(["read", "show", "send"]);
});

it("omits unavailable sign-in controls and uses a short empty state", async () => {
  await mount(open(first, true, { managed: true, canReveal: false }));
  expect(get("No messages yet.")).toBeTruthy();
  expect(root.all().some(x => x.textContent.includes("Up to 40 lines"))).toBe(false);
  get("New conversation").click();
  expect(root.all().some(x => x.textContent.startsWith("Show my sign-in"))).toBe(false);
  expect(root.all().filter(x => x.textContent.includes("Touch ID"))).toHaveLength(1);
});

it("waits for a full dwell on the new read boundary, leaving manual refusals visible", async () => {
  const page = (readThrough: number) => open({ ...first, unread: 1, readThrough }, true, { history: "7" });
  const ui = await mount(page(10));
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  await vi.advanceTimersByTimeAsync(850);
  await ui.reply({ ok: false, error: "Old boundary" });
  await ui.reply(page(11));
  await vi.advanceTimersByTimeAsync(849);
  expect(get("error").textContent).toBe("");
  expect(ui.calls.map(x => x.action)).toEqual(["read", "show"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: 1, through: 11 });
  await ui.reply(open({ ...first, unread: 1, readThrough: 12 }));
  get("Mark read and delete through this line").click();
  await ui.reply({ ok: false, error: "Please review again." });
  expect(get("error").textContent).toBe("Please review again.");
});

it("keeps the compact contact search separate from account controls and retains the draft", async () => {
  const ui = await mount(open(first));
  get("Message").typeText("still here");
  get("New conversation").click();
  const field = get("Name or account ID");
  const controls = get("setup-controls");
  expect(get("setup-screen").contains(controls)).toBe(true);
  expect(get("setup-field").contains(field)).toBe(true);
  expect(get("account-settings").hidden).toBe(true);
  expect(get("setup-submit").contains(get("Message settings"))).toBe(true);
  expect(get("Find account").disabled).toBe(true);
  field.typeText("  ");
  forms()[0].submit();
  expect(ui.calls).toEqual([]);
  field.typeText("river");
  expect(get("Find account").disabled).toBe(false);
  get("Message settings").click();
  expect(get("account-settings").hidden).toBe(false);
  await ui.reply(open(first));
  get("Message settings").click();
  expect(field.value).toBe("river");
  get("Back").click();
  expect(get("Message").value).toBe("still here");
});

it("keeps pins out of the row and reveals no incoming request text", async () => {
  const incoming = { ...first, request: true, name: "River",
    lines: [{ id: 1, mine: false, state: "received" as const, text: "private line", time: "" }] };
  const ui = await mount(open(incoming, true, {contacts:[incoming,second]}));
  expect(root.all().some(n => n.className.includes("tool pin"))).toBe(false);
  const labels = root.all().map(x => x.textContent);
  expect(labels).toContain("Conversations");
  expect(get("contacts").all().some(n => n.textContent.includes("private line"))).toBe(false);
  expect(get("contacts").all().some(n => n.tag === "small")).toBe(false);
  ui.notify("lock");
  expect(root.all().some(n => n.textContent === "River" || n.textContent === "Pinned")).toBe(false);
});

it("opens only the private account controls, preserves a draft and waits out a refresh", async () => {
  const initial = open(first, true, { history: "7", managed: true });
  const ui = await mount(initial);
  get("Message").typeText("still writing");
  ui.notify("changed");
  ui.notify("settings");
  await ui.reply(initial);
  expect(get("Account and privacy")).toBeTruthy();
  await ui.reply(initial);
  expect(get("Local message history").value).toBe("7");
  expect(get("No blocked contacts.")).toBeTruthy();
  expect(root.all().some(x => x.attrs.get("aria-label") === "Name or account ID")).toBe(false);
  get("Back").click();
  expect(get("Message").value).toBe("still writing");
  expect(ui.calls).toEqual([{ action: "show", chat: first.chat }, { action: "privacy" }]);
});

it("never unlocks or changes a profile in response to a settings shortcut", async () => {
  const ui = await mount({ ok: true, inbox: { state: "locked", mode: "saved" } });
  ui.notify("settings");
  expect(root.all().some(x => x.textContent === "Account and privacy")).toBe(false);
  expect(ui.calls).toEqual([]);
});

it("waits for the focus refresh before opening the chosen conversation once", async () => {
  const ui = await mount(open());
  ui.event("focus");
  const row = root.all().find(x => x.getAttribute("data-account") === second.account)!;
  row.click();
  row.click();
  expect(ui.calls).toEqual([{ action: "show", chat: 1 }]);
  await ui.reply(open());
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: 2 });
  expect(ui.calls).toHaveLength(2);
  await ui.reply(open(second));
});

it.each(["changed", "locked", "unfocused", "same"])("guards a pending Accept during a focus refresh (%s)", async mode => {
  const stranger = { ...first, verified: false, name: "test", request: true };
  const ui = await mount(open(stranger));
  ui.event("focus");
  get("Accept").click();
  if (mode === "locked") ui.notify("lock");
  if (mode === "unfocused") ui.focus(false);
  await ui.reply(open(mode === "changed" ? { ...stranger, safety: "other" } : stranger));
  expect(ui.calls.filter(x => x.action === "answer")).toHaveLength(mode === "same" ? 1 : 0);
});

it("shows an active conversation and stops it from the private pane without a session handle", async () => {
  const conversations = [{ account: first.account, chat: first.chat, agent: "Claude Code", stopId: 17 }];
  const f = await mount(open(first, true, { conversations }));
  expect(root.all().some(c => c.textContent.includes("Claude Code") && c.textContent.includes("Active"))).toBe(true);
  const stop = get("Stop");
  stop.click();
  expect(f.calls).toEqual([{ action: "stopConversation", account: first.account, chat: first.chat, stopId: 17 }]);
  await f.reply(open());
  await f.reply(open());
  expect(stop.isConnected).toBe(false);
});

it("keeps Stop available at the credit check without exposing the agent session", async () => {
  const conversations = [{ account: first.account, chat: first.chat, agent: "Claude Code", stopId: 19, idle: true, idlePaused: true }];
  const f = await mount(open(first, true, { conversations }));
  expect(root.all().some(c => c.textContent.includes("Claude Code") && c.textContent.includes("Paused"))).toBe(true);
  expect(root.all().some(c => c.textContent.includes("50 turns without you") && c.textContent.includes("credits"))).toBe(true);
  get("Stop").click();
  expect(f.calls).toEqual([{ action: "stopConversation", account: first.account, chat: first.chat, stopId: 19 }]);
  await f.reply(open());
  await f.reply(open());
});

it("puts the hidden count below the selectable message and refreshes it independently", async () => {
  const line = { id: 1, text: "visible", hidden: 3, mine: false, state: "received" as const, time: "2026-01-01T10:20:00Z" };
  const ui = await mount(open({ ...first, lines: [line] }));
  expect(get("visible").tag).toBe("div");
  expect(get("3 hidden characters removed").tag).toBe("small");
  ui.notify("changed");
  await ui.reply(open({ ...first, lines: [{ ...line, hidden: 1 }] }));
  expect(get("1 hidden character removed").tag).toBe("small");
});

it("shows only a quiet fold until Other requests is opened, with the usual warning and actions", async () => {
  const other = { ...second, name:"Guest", request:true, other:true, unread:5 };
  const page = { contacts:[first,other] };
  const f = await mount(open(first,true,page));
  expect(root.all().some(c => c.textContent === "Guest" || c.className === "badge")).toBe(false);
  get("Other requests (1)").click();
  get("Guest, 5 unread").click();
  expect(f.calls).toEqual([{action:"show",chat:2}]);
  await f.reply(open(other,true,page));
  expect(get("AgenC never asks for passwords or recovery codes in Messages.")).toBeTruthy();
  expect(get("Accept")).toBeTruthy();
  get("Block").click();
  expect(f.calls.at(-1)).toEqual({action:"block",chat:2,account:second.account});
});

it("offers Block next to Stop even when a different conversation is displayed", async () => {
  const f = await mount(open(first,true,{conversations:[{...second,agent:"Codex",stopId:21}]}));
  get("Block").click();
  expect(f.calls).toEqual([{action:"block",chat:2,account:second.account}]);
});

it("keeps all pasted characters and names the server limit as soon as the draft is too large", async () => {
  const f = await mount(open());
  const field = get("Message");
  expect(field).not.toHaveProperty("maxLength",16384);
  for (const paste of ["a".repeat(20000),"🙂".repeat(4097)]) {
    field.typeText(paste);
    expect(get("error").textContent).toMatch(/server.*16,384 bytes/i);
    field.enter();
    expect(field.value).toBe(paste);
    expect(f.calls).toEqual([]);
  }
  field.typeText("🙂".repeat(4096));
  expect(get("error").textContent).toBe("");
  field.enter();
  expect(f.calls[0]).toMatchObject({action:"send",text:field.value});
});

it("offers both privacy choices while listed and keeps the last server answer on screen", async () => {
  const f = await mount(open(null));
  f.notify("settings");
  const extra = { listed:true, directMessages:"everybody" as const, contacts:[first] };
  await f.reply(open(null,true,extra));
  expect(get("Everyone").attrs.get("aria-pressed")).toBe("true");
  expect(root.all().some(x => /strangers/i.test(x.textContent))).toBe(true);
  get("Only my contacts").click();
  expect(f.calls.at(-1)).toEqual({action:"privacy",value:"contacts"});
  await f.reply(open(null,true,extra));
  expect(get("Everyone").attrs.get("aria-pressed")).toBe("true");
});

const everybody = open(null, true, { directMessages: "everybody", contacts: [first] });
const onlyContacts = open(null, true, { directMessages: "contacts", contacts: [first] });
async function privacyPage() {
  const ui = await mount(everybody);
  ui.notify("settings");
  await ui.reply(everybody);
  const section = () => root.all().find(x => x.children.some(child => child.textContent === "Who can write to you"))!;
  // The note stands beside the setting, not at the end of the page.
  const note = () => section().children.filter(x => !x.hidden && x.attrs.get("role") === "status")
    .map(x => x.textContent).join();
  const chosen = () => ["Everyone", "Only my contacts"].filter(name => get(name).attrs.get("aria-pressed") === "true");
  return { ...ui, note, chosen };
}

it.each(["settings", "new conversation"])("shows the own name as soon as the server has confirmed it, on the open page (%s)", async page => {
  const profile = (extra: Partial<Open> & ConversationView) => open(null, true, { managed: true, contacts: [], directMessages: "everybody", ...extra });
  const before = profile({ discoverable: false }), after = profile({ discoverable: true, ownName: "river_7" });
  const ui = await mount(before);
  if (page === "settings") {
    ui.notify("settings");
    await ui.reply(before);
  }
  const shown = (text: string) => root.all().some(x => !x.hidden && x.tag !== "div" && x.textContent === text);
  const waiting = "Your name is not confirmed for search. Share your account ID instead.";
  expect([shown("river_7"), shown(waiting)]).toEqual([false, true]);
  ui.notify("changed");
  await ui.reply(after);
  expect([shown("river_7"), shown(waiting)]).toEqual([true, false]);
  ui.notify("changed");
  await ui.reply(before);
  expect([shown("river_7"), shown(waiting)]).toEqual([false, true]);
});

it("says at once that a choice of who can write is on its way, and clears that once the server has it", async () => {
  const ui = await privacyPage();
  expect(ui.note()).toBe("");
  get("Only my contacts").click();
  expect(ui.note()).toBe("Please wait…");
  expect(ui.chosen()).toEqual(["Everyone"]);
  expect(get("Requests you have not answered stay hidden.").hidden).toBe(true);
  await ui.reply(onlyContacts);
  expect(ui.note()).toBe("");
  expect(ui.chosen()).toEqual(["Only my contacts"]);
  expect(get("Requests you have not answered stay hidden.").hidden).toBe(false);
});

it.each(["refused", "unchanged"])("says beside the setting that nothing changed and shows the server's choice (%s)", async why => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  await ui.reply(why === "refused" ? { ok: false, error: "Could not finish." } :
    open(null, true, { directMessages: "everybody", contacts: [first], notice: "The server did not confirm the change. Try again." }));
  expect(ui.note()).toBe("Not changed. Try again.");
  expect(get("error").textContent).toBe("");
  expect(ui.chosen()).toEqual(["Everyone"]);
  get("Only my contacts").click();
  expect(ui.note()).toBe("Please wait…");
  await ui.reply(onlyContacts);
  expect(ui.note()).toBe("");
  // Another page starts without the old note.
  get("Only my contacts").click();
  await ui.reply({ ok: false, error: "Could not finish." });
  get("Back").click();
  ui.notify("settings");
  await ui.reply(onlyContacts);
  expect(ui.note()).toBe("");
});

it("keeps the reason when the server has the choice but not all contacts", async () => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  const notice = "The server could not confirm your contacts. Try again.";
  await ui.reply(open(null, true, { directMessages: null, contacts: [first], notice }));
  expect(ui.note()).toBe("Could not confirm this setting with the server.");
  expect(get("error").textContent).toBe(notice);
});

it("never drops a choice silently while a refresh or another choice is on its way", async () => {
  const ui = await privacyPage();
  ui.notify("changed");
  get("Only my contacts").click();
  expect(ui.note()).toBe("Please wait…");
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: null });
  await ui.reply(everybody);
  expect(ui.calls.at(-1)).toEqual({ action: "privacy", value: "contacts" });
  expect(ui.note()).toBe("Please wait…");
  await ui.reply(onlyContacts);
  expect(ui.note()).toBe("");
  // The connection changed during the refresh, so the press does not go on.
  ui.notify("changed");
  get("Everyone").click();
  await ui.reply(open(null, false, { directMessages: "contacts", contacts: [first] }));
  expect(ui.calls.filter(call => call.action === "privacy" && call.value === "everybody")).toEqual([]);
  expect(ui.note()).toBe("Not changed. Try again.");
  // A second choice has to wait for the first one.
  get("Everyone").click();
  get("Only my contacts").click();
  await ui.reply(everybody);
  expect(ui.calls.at(-1)).toEqual({ action: "privacy", value: "everybody" });
  expect(ui.chosen()).toEqual(["Everyone"]);
  expect(ui.note()).toBe("Not changed. Try again.");
});

it("returns to the setting after the session ended during a choice", async () => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  ui.notify("lock");
  await ui.reply({ ok: false, error: "The Messages session ended." });
  ui.notify("changed");
  expect(ui.calls.at(-1)).toEqual({ action: "start" });
  await ui.reply(open(first, true, { directMessages: "everybody" }));
  expect(ui.calls.at(-1)).toEqual({ action: "privacy" });
  expect(ui.note()).toBe("Not changed. Try again.");
  await ui.reply(everybody);
  expect(ui.note()).toBe("Not changed. Try again.");
  expect(ui.chosen()).toEqual(["Everyone"]);
});

it("reads who can write once more when the connection is back, and only then", async () => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  ui.notify("lock");
  await ui.reply({ ok: false, error: "The Messages session ended." });
  ui.notify("changed");
  const offline = open(null, false, { directMessages: null });
  await ui.reply(offline);
  await ui.reply(offline);
  expect(ui.chosen()).toEqual([]);
  ui.notify("changed");
  await ui.reply(offline);
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: null });
  ui.notify("changed");
  await ui.reply(open(null, true, { directMessages: null }));
  expect(ui.calls.at(-1)).toEqual({ action: "privacy" });
  await ui.reply(everybody);
  expect(ui.chosen()).toEqual(["Everyone"]);
  expect(ui.note()).toBe("Not changed. Try again.");
  ui.notify("changed");
  await ui.reply(everybody);
  expect(ui.calls.filter(call => call.action === "privacy")).toHaveLength(4);
});

it("reads who can write once more in the settings under a new conversation, while they are unfolded", async () => {
  const ui = await mount(open(null, false));
  const asked = () => ui.calls.filter(call => call.action === "privacy").length;
  const offline = open(null, false, { directMessages: null }), online = open(null, true, { directMessages: null });
  get("Message settings").click();
  await ui.reply(offline);
  expect(asked()).toBe(1);
  ui.notify("changed");
  await ui.reply(online);
  expect(asked()).toBe(2);
  await ui.reply(open(null, true, { directMessages: "everybody" }));
  expect(get("Everyone").getAttribute("aria-pressed")).toBe("true");
  // Folded away again, nobody asks.
  get("Message settings").click();
  ui.notify("changed");
  await ui.reply(offline);
  ui.notify("changed");
  await ui.reply(online);
  expect(asked()).toBe(2);
});

it("does not return to the setting after the person's own Lock", async () => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  get("Lock").click();
  expect(ui.calls.at(-1)).toEqual({ action: "lock" });
  ui.notify("lock");
  await ui.settle({ ok: true, inbox: { state: "locked", mode: "saved" } });
  ui.notify("changed");
  await ui.reply(open(null));
  expect(ui.calls.at(-1)).toEqual({ action: "start" });
  expect(() => get("Who can write to you")).not.toThrow();
  expect(root.all().some(x => x.textContent === "Not changed. Try again.")).toBe(false);
});

it("tells on a settings page that another press waits, and that it was not done", async () => {
  const ui = await privacyPage();
  ui.notify("changed");
  forms().find(form => form.all().some(x => x.textContent === "Apply to all chats"))!.submit();
  expect(get("status").textContent).toBe("Please wait…");
  await ui.reply(everybody);
  expect(ui.calls.at(-1)).toMatchObject({ action: "history" });
  await ui.reply(everybody);
  expect(get("status").textContent).toBe("");
  ui.notify("changed");
  forms().find(form => form.all().some(x => x.textContent === "Apply to all chats"))!.submit();
  await ui.reply({ ok: false, error: "Messages did not answer." });
  expect(ui.calls.filter(call => call.action === "history")).toHaveLength(1);
  expect(get("error").textContent).toBe("Not done. Try again.");
});

const past = (from: number, to: number): Thread["lines"] => Array.from({ length: to - from + 1 }, (_, i) => ({
  id: from + i, mine: false, text: "Line " + (from + i), state: "received", time: "",
}));
const shownLines = () => get("lines").all().filter(x => /^Line \d+$/.test(x.textContent)).map(x => Number(x.textContent.slice(5)));

it("loads older messages on request, above the others, and keeps the draft", async () => {
  const thread = { ...first, lines: past(81, 120), earlier: true };
  const ui = await mount(open(thread));
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 300, scrollTop: 0 });
  const input = get("Message");
  input.typeText("my draft");
  expect(get("lines").children[0]).toBe(get("Show older messages"));
  get("Show older messages").click();
  expect(ui.calls).toEqual([{ action: "older", chat: 1, account: first.account }]);
  expect(root.attrs.has("aria-busy")).toBe(false);
  await ui.reply(open({ ...thread, older: past(41, 80) }));
  expect(shownLines()).toEqual(past(41, 120).map(line => line.id));
  expect(get("lines").children[0]).toBe(get("Show older messages"));
  expect(get("lines").all().some(x => x.attrs.has("data-arrived"))).toBe(false);
  expect(input.isConnected && input.value).toBe("my draft");
  get("Show older messages").click();
  await ui.reply(open({ ...first, lines: thread.lines, older: past(1, 80) }));
  expect(shownLines()).toEqual(past(1, 120).map(line => line.id));
  expect(() => get("Show older messages")).toThrow();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ui.calls.map(call => call.action)).toEqual(["older", "older"]);
});

it("names the limit instead of a button, and offers nothing for a short, paused or unanswered chat", async () => {
  await mount(open({ ...first, lines: past(361, 400), older: past(1, 360), earlier: false }));
  expect(get("Only the last 400 messages are shown.").tag).toBe("p");
  expect(() => get("Show older messages")).toThrow();
  for (const thread of [{ ...first, lines: past(1, 40) }, { ...first, codeMismatch: true, codeRequired: true }, { ...first, request: true, lines: past(1, 20) }]) {
    await mount(open(thread));
    expect(root.all().some(x => x.className === "older")).toBe(false);
  }
});

it("still marks only the lines in the last page as read with older ones open", async () => {
  const thread = { ...first, lines: past(41, 80), older: past(1, 40), unread: 1, readThrough: 80 };
  const ui = await mount(open(thread, true, { history: "forever" }));
  const lines = get("lines") as Control & { onscroll: () => void; scrollTop: number };
  Object.assign(lines, { clientHeight: 100, scrollHeight: 900, scrollTop: 300 });
  lines.onscroll();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ui.calls).toEqual([]);
  lines.scrollTop = 800;
  lines.onscroll();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ui.calls).toEqual([{ action: "read", chat: 1, through: 80 }]);
});

it.each(["Block", "Lock", "another chat"])("drops older messages that arrive after %s", async why => {
  const thread = { ...first, lines: past(81, 120), earlier: true };
  const ui = await mount(open(thread));
  get("Show older messages").click();
  if (why === "Block") ui.notify("blocked", first.account);
  if (why === "Lock") ui.notify("lock");
  if (why === "another chat") get(second.account).click();
  await ui.reply(open({ ...thread, older: past(41, 80) }));
  if (why === "another chat") {
    expect(ui.calls.at(-1)).toEqual({ action: "show", chat: 2 });
    await ui.reply(open(second));
    expect(get("lines")).toBeTruthy();
  }
  expect(root.all().some(x => /^Line/.test(x.textContent))).toBe(false);
  expect(root.all().some(x => x.className === "older")).toBe(false);
});

it("blocks the menu's account without selecting it or reading its messages", async () => {
  vi.stubGlobal("innerHeight",900);
  const f = await mount(open(first,true,{contacts:[first,{...second,name:"Another"}]}));
  get("Options for Another").click();
  get("Block").click();
  expect(f.calls).toEqual([{action:"block",chat:2,account:second.account}]);
});

it("removes a blocked thread immediately even when the private view is detached", async () => {
  const current = { ...first, lines: [{ id:2,mine:false,state:"received" as const,text:"Text to clear",time:"" }] };
  const f = await mount(open(current));
  const line = get("Text to clear");
  f.focus(false);
  f.notify("blocked",first.account);
  expect(line.isConnected).toBe(false);
  expect(get("contacts").all().some(c => c.attrs.get("data-account") === first.account)).toBe(false);
});

it("opens the pinned seller after an outstanding refresh, without carrying a draft across", async () => {
  const ui = await mount(open());
  get("Message").typeText("for the other person");
  ui.notify("changed");
  ui.notify({ name: "poet", account: second.account });
  await ui.reply(open());
  expect(ui.calls).toEqual([{ action: "show", chat: 1 }, { action: "open", account: "poet", expected: second.account }]);
  await ui.reply(open(second));
  expect(get("Message").value).toBe("");
  expect(ui.calls.some(r => r.action === "send")).toBe(false);
});

it.each([false, true])("takes the person shown before off the page at once while a seller's conversation opens (during a refresh %s)", async refreshing => {
  const ui = await mount(open());
  const former = get("Message");
  former.typeText("half a line");
  if (refreshing) ui.notify("changed");
  ui.notify({ name: "poet", account: second.account });
  // Words typed now have no field to land in, least of all the one of the other person.
  expect(former.isConnected).toBe(false);
  expect(root.all().some(x => x.tag === "textarea" || x.tag === "input" && x.type !== "search")).toBe(false);
  expect(get("Opening the conversation with poet…")).toBeTruthy();
  if (refreshing) await ui.reply(open());
  expect(former.isConnected).toBe(false);
  expect(ui.calls.at(-1)).toEqual({ action: "open", account: "poet", expected: second.account });
  await ui.reply(open(second));
  expect(get("Message").value).toBe("");
  expect(root.all().some(x => x.textContent.startsWith("Opening the conversation"))).toBe(false);
});

it("says why a seller's conversation did not open, and never leaves the page waiting", async () => {
  const ui = await mount(open());
  ui.notify({ name: "poet", account: second.account });
  await ui.reply({ ok: false, error: "This account does not match the seller's public entry. Nothing was sent." });
  expect(get("error").textContent).toBe("This account does not match the seller's public entry. Nothing was sent.");
  expect(get("Name or account ID")).toBeTruthy();
  expect(root.all().some(x => x.textContent.startsWith("Opening the conversation"))).toBe(false);
  // Blocked before the conversation could be asked for: the former one stands there again.
  const again = await mount(open());
  again.notify("changed");
  again.notify({ name: "poet", account: second.account });
  again.notify("blocked", second.account);
  expect(get("Message")).toBeTruthy();
  await again.reply(open());
  expect(again.calls).toEqual([{ action: "show", chat: 1 }]);
});

it("shows no notice for a refresh behind another window, and takes any other one away once a refresh works", async () => {
  const ui = await mount(open());
  const notice = () => get("error").textContent;
  ui.notify("changed");
  await ui.reply({ ok: false, error: "Messages is locked.", covered: true });
  expect(notice()).toBe("");
  ui.notify("changed");
  await ui.reply({ ok: false, error: "Messages did not answer." });
  expect(notice()).toBe("Messages did not answer.");
  ui.notify("changed");
  await ui.reply(open());
  expect(notice()).toBe("");
});

it("leaves an empty field to the writing cursor, shows the draft in its text layer, and names nobody in it", async () => {
  const lena = { ...first, name: "lena" };
  const ui = await mount(open(lena));
  const field = () => get("Message") as Control & { placeholder?: string };
  const shown = () => get("message-text").children.map(part => part.textContent).join("");
  expect(field().placeholder).toBe("");
  expect(shown()).toBe("\u200b");
  cursor.refresh.mockClear();
  field().typeText("Hello\n");
  expect(shown()).toBe("Hello\n\u200b");
  field().typeText("Hello");
  expect(shown()).toBe("Hello");
  expect(cursor.refresh).toHaveBeenCalledTimes(2);
  cursor.stop.mockClear();
  ui.notify("changed");
  await ui.reply(open({ ...lena, changed: true }));
  expect(cursor.stop).toHaveBeenCalledOnce();
  expect(field().placeholder).toBe("Sending is paused");
});

it("draws the writing cursor by the same rules as a chat with an agent", () => {
  const read = (path: string) => readFileSync(new URL("../src/renderer/" + path, import.meta.url), "utf8");
  const app = read("styles.css");
  const rules = app.slice(app.indexOf(".composer-caret-layer {"), app.indexOf("html:root .app .composer textarea::placeholder"))
    .replaceAll("html:root .app .composer textarea", ".message-area textarea").replaceAll("var(--text)", "var(--ink)").trim();
  expect(rules).toContain(".composer-caret-shape");
  expect(read("src/messages/messages.css")).toContain(rules);
});

it("marks unread chats in the colour of the number beside Messages in the menu", () => {
  const read = (path: string) => readFileSync(new URL("../src/renderer/" + path, import.meta.url), "utf8");
  // This page gets no styles.css, so it names the app's own accent for light and dark itself.
  const accents = [...read("styles.css").matchAll(/--ui-accent: (#[0-9a-f]{6});/g)].map(match => match[1]);
  expect(accents).toHaveLength(2);
  expect(read("src/messages/messages.css")).toContain(`--unread:var(--ui-accent,light-dark(${accents.join(",")}));`);
});

it("keeps the private connection notice in place while the composer and its draft stay put", async () => {
  const ui = await mount(open(first,false));
  const field = get("Message");
  field.typeText("unsent");
  ui.notify({connection:"connecting"});
  const line = get("Connecting privately…");
  ui.notify({connection:"blocked"});
  expect(get("This network may block the private connection. Your internet address stays hidden.")).toBe(line);
  ui.notify({connection:"away"});
  expect(get("The chat server does not answer. Messages keeps trying. Your address stays hidden.")).toBe(line);
  get("Try again").click();
  expect(ui.connection).toHaveBeenCalledWith("retry");
  expect(get("Message")).toBe(field);
  expect(field.value).toBe("unsent");
  get("Connection settings").click();
  await ui.reply(open(first,false));
  expect(get("Hide my internet address").getAttribute("aria-checked")).toBe("true");
  ui.notify({connection:"direct"});
  expect(get("Hide my internet address").getAttribute("aria-checked")).toBe("false");
  get("Hide my internet address").click();
  expect(ui.connection).toHaveBeenLastCalledWith(true);
  get("Back").click();
  expect(get("Message").value).toBe("unsent");
});
it("offers the switch before signup and explains why a private connection is unavailable",async()=>{
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  const field = get("Username");
  field.typeText("river");
  for (const [connection,pattern] of [["unavailable",/cannot connect privately/],["damaged",/Tor/],["clock",/clock/]] as const) {
    ui.notify({connection});
    expect(root.all().some(n=>pattern.test(n.textContent))).toBe(true);
    expect(get("Username")).toBe(field);
  }
  expect(get("Hide my internet address").getAttribute("aria-checked")).toBe("true");
  expect(ui.calls).toEqual([]);
});

it("keeps contact text in a message literal and puts the check only in Contact details", async () => {
  const text = "agenc:river:" + "s".repeat(43);
  const thread = { ...first, checked: false, lines: [{ id: 8, mine: false, text, time: "2026-01-02T03:04:05Z",
    state: "received" as const }] };
  const ui = await mount(open(thread));
  expect(root.all().some(x => x.textContent === text)).toBe(true);
  expect(root.all().some(x => x.tag === "a" || x.tag === "img" || x.textContent === "Not checked yet.")).toBe(false);
  expect(ui.calls).toEqual([]);
  get("Details").click();
  expect(get("Not checked yet.")).toBeTruthy();
  expect(get("Ask for their contact text and paste it here.")).toBeTruthy();
  const field = get("Contact text");
  field.typeText(text);
  forms().find(f => f.contains(field))!.submit();
  expect(ui.calls).toEqual([{ action: "checkContact", account: first.account, chat: 1, text }]);
  await ui.reply(open({ ...thread, checked: true }));
  expect(get("Checked with the contact code.")).toBeTruthy();
  get("Back").click();
  expect(root.all().some(x => x.textContent === "Checked with the contact code.")).toBe(false);
});

it("refuses an internal line break before the browser can turn a damaged paste into a valid contact", async () => {
  const ui = await mount(open(null));
  const field = get("Name or account ID");
  const preventDefault = vi.fn();
  const text = "agenc:ri\nver:" + "g".repeat(43);
  (field as Control & { onpaste(e: object): void }).onpaste({ clipboardData: { getData: () => text }, preventDefault });
  expect(preventDefault).toHaveBeenCalled();
  expect(get("error").textContent).toMatch(/contact text/i);
  expect(ui.calls).toEqual([]);
  field.typeText("  " + text.replace("\n", "") + " ");
  forms()[0].submit();
  expect(ui.calls).toEqual([{ action: "open", account: "  " + text.replace("\n", "") + " " }]);
});

it("offers no shortcut to accept a changed identity that had a code", async () => {
  const thread = { ...first, changed: true, checked: false, codeMismatch: true };
  await mount(open(thread));
  expect(get("Message").disabled).toBe(true);
  get("Details").click();
  expect(root.all().some(x => x.textContent === "Accept new identity")).toBe(false);
  expect(get("Check and accept new identity")).toBeTruthy();
  expect(get("Contact text")).toBeTruthy();
});

it("says that checks are unavailable in details without claiming a comparison", async () => {
  const thread = { ...first, checked: false, cannotCheck: true };
  await mount(open(thread));
  get("Details").click();
  expect(root.all().some(x => /cannot check contacts/i.test(x.textContent))).toBe(true);
  expect(root.all().some(x => x.textContent === "Checked with the contact code.")).toBe(false);
});

it("offers Contact details for a refused first meeting without starting a chat", async () => {
  const ui = await mount(open(null, true, { contacts: [] }));
  const text = "agenc:river:" + "s".repeat(43);
  get("Name or account ID").typeText(text);
  forms()[0].submit();
  await ui.reply({ ok: false, error: "This account does not match the contact code.", checkAccount: first.account });
  get("Contact details").click();
  const field = get("Contact text");
  const next = "agenc:river:" + "g".repeat(43);
  field.typeText(next);
  forms().find(f => f.contains(field))!.submit();
  expect(ui.calls).toEqual([{ action: "open", account: text },
    { action: "checkFirstContact", account: first.account, text: next }]);
});

it("shows the moving mark and what it waits for during a signup, and the form again with the answer", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  const field = get("Username");
  field.typeText("river");
  const note = get("connection-note"), moving = get("connecting");
  const shown = () => [moving.hidden ? "" : moving.lastElementChild!.textContent, root.attrs.get("data-setting-up")];
  // The connection starts while the person fills in the form. The form stays, and the mark moves under it.
  ui.notify({connection:"connecting"});
  expect(shown()).toEqual(["connecting privately","false"]);
  expect(note.contains(get("This can take a few seconds."))).toBe(true);
  ui.notify({connection:"ready"});
  expect(shown()).toEqual(["","false"]);
  forms()[0].submit();
  expect(shown()).toEqual(["creating your account","true"]);
  ui.notify({connection:"connecting"});
  expect(shown()).toEqual(["connecting privately","true"]);
  // What stops the connection brings the form back, with what can be done about it.
  ui.notify({connection:"blocked"});
  expect(shown()).toEqual(["","false"]);
  expect(get("Try again").hidden).toBe(false);
  ui.notify({connection:"ready"});
  expect(shown()).toEqual(["creating your account","true"]);
  await ui.reply({ok:false,error:"Choose another name."});
  expect(shown()).toEqual(["","false"]);
  expect(get("connection-note")).toBe(note);
  expect(get("Username")).toBe(field);
  expect(field.disabled).toBe(false);
  expect(ui.calls).toHaveLength(1);
});

it("keeps a short private reconnect silent, including the offline hint, without losing the draft", async () => {
  const ui = await mount(open());
  ui.notify({connection:"ready"});
  const input = get("Message");
  input.typeText("unsent");
  for (const ms of [9_999, 10_001]) {
    ui.notify({connection:"connecting"});
    ui.notify("changed");
    await ui.reply(open(first,false));
    await vi.advanceTimersByTimeAsync(9999);
    expect(get("connection-note").hidden).toBe(true);
    expect(get("Send").disabled).toBe(false);
    expect(get("Enter to queue on this device. Messages sends it once connected.").hidden).toBe(true);
    if (ms > 10_000) {
      await vi.advanceTimersByTimeAsync(2);
      expect(get("connection-note").hidden).toBe(false);
      expect(get("Queue").disabled).toBe(false);
    }
    ui.notify({connection:"ready"});
    ui.notify("changed");
    await ui.reply(open());
    await vi.advanceTimersByTimeAsync(10_001);
    expect(get("connection-note").hidden).toBe(true);
    expect(get("Message")).toBe(input);
    expect(input.value).toBe("unsent");
  }
});

it("gives a waiting line its words only without a connection, after the same short silence", async () => {
  const thread = { ...first, lines: [{ id: 1, mine: true, text: "see you there", state: "queued" as const, time: "2026-01-02T03:04:05Z" }] };
  const words = () => root.all().some(n => n.textContent === "Queued on this device");
  const ui = await mount(open(thread));
  ui.notify({connection:"ready"});
  expect(words()).toBe(false);
  ui.notify({connection:"connecting"});
  ui.notify("changed");
  await ui.reply(open(thread,false));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(words()).toBe(false);
  await vi.advanceTimersByTimeAsync(2);
  expect(words()).toBe(true);
  ui.notify({connection:"ready"});
  ui.notify("changed");
  await ui.reply(open(thread));
  expect(words()).toBe(false);
});

it("offers one Continue for a new name only in the form and forgets it on edit", async () => {
  const ui = await mount(open(null));
  const field = get("Name or account ID");
  expect((field as Control & { placeholder: string }).placeholder).toBe("Paste their contact");
  const error = "AgenC can't check yet that this is river. Ask for their contact and paste it here, or continue without the check.";
  field.typeText("river");
  forms()[0].submit();
  await ui.reply({ ok: false, confirmAccount: first.account, error });
  expect(get(error)).toBeTruthy();
  const old = get("Continue");
  field.typeText("rivers");
  old.click();
  expect(ui.calls).toHaveLength(1);
  expect(root.all().some(x => x.textContent === error)).toBe(false);
  field.typeText("river");
  forms()[0].submit();
  await ui.reply({ ok: false, confirmAccount: first.account, error });
  get("Continue").click();
  expect(ui.calls.at(-1)).toEqual({ action: "open", account: "river", continueWith: first.account });
  await ui.reply(open());
  expect(root.all().some(x => x.textContent === error)).toBe(false);
  get("Details").click();
  expect(get("Not checked yet.")).toBeTruthy();
});

it("opens the new chat without the draft or warnings for the old contact", async () => {
  const ui = await mount(open({ ...first, checked: true, codeRequired: true }));
  get("Message").typeText("for the old key");
  get("Details").click();
  get("Contact text").typeText("agenc:river:" + "s".repeat(43));
  get("Check code").click();
  const form = forms().find(f => f.all().includes(get("Check code")))!;
  form.submit();
  await ui.reply(open({ ...first, chat: 3, checked: true, codeRequired: true }));
  expect(get("Message").value).toBe("");
  expect(ui.calls.some(r => r.action === "send")).toBe(false);
});

it("reports a checked code without inventing a safety number comparison", async () => {
  await mount(open({ ...first, checked: true, codeRequired: true, verified: true }));
  get("Details").click();
  expect(get("Checked with the contact code.")).toBeTruthy();
  expect(root.all().some(x => x.textContent === "Verified safety number")).toBe(false);
});

it.each(["connecting","blocked","away","clock","damaged","unavailable"] as const)(
  "removes Connected on %s and ignores a late online snapshot",async connection=>{
    const ui = await mount(open(null));
    ui.notify({connection:"ready"});
    const label = get("Connected");
    ui.notify("changed");
    ui.notify({connection});
    const immediate = label.textContent;
    await ui.reply(open(null,true));
    expect(label.textContent).toBe("Offline");
    expect(immediate).toBe("Offline");
    ui.notify({connection:"ready"});
    ui.notify("changed");
    await ui.reply(open(null,true));
    expect(label.textContent).toBe("Connected");
  });

it.each([["Show it", "ready", "sending"], ["Hide", "direct", "unsure"]] as const)(
  "treats an ordinary lock during %s as an interruption even before the switch returns", async (_choice, connection, state) => {
    const ui = await mount(open());
    const change = async (thread: Thread) => {
      ui.notify({ connection });
      ui.notify("settings");
      await ui.reply(open(thread));
      ui.connection.mockImplementationOnce(async () => { ui.notify("lock"); return true; });
      get("Hide my internet address").click();
      await Promise.resolve();
      expect(ui.connection).toHaveBeenLastCalledWith(connection === "direct");
      expect(root.className).toBe("locked");
      return get("error").textContent;
    };
    const line = { id: 1, mine: true, text: "Hello", time: "2026-03-20T09:10:11Z", state };
    // A waiting message stays in the conversation and goes out later. One on its way may have been lost.
    expect(await change({ ...first, waiting: 1, lines: [{ ...line, state: "queued" }] })).toBe("");
    ui.notify("changed");
    await ui.reply(open());
    expect(await change({ ...first, waiting: 1, lines: [line] })).toContain("may not have been sent");
  });

it("cannot leave a hidden-address promise on the direct setup screen", async()=>{
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"saved",
    notice:"Messages cannot connect privately. Your internet address stays hidden."}});
  ui.notify({connection:"unavailable"});
  ui.notify({connection:"direct"});
  expect(get("Hide my internet address").getAttribute("aria-checked")).toBe("false");
  expect(root.all().some(n=>n.textContent.includes("stays hidden"))).toBe(false);
});

it("clears Connected on a direct disconnect while keeping the switch off",async()=>{
  const ui = await mount(open(null));
  ui.notify({connection:"direct"});
  const label = get("Connected");
  ui.notify({connection:"direct",online:false});
  expect(label.textContent).toBe("Offline");
  expect(get("Hide my internet address").getAttribute("aria-checked")).toBe("false");
  ui.notify({connection:"direct",online:true});
  ui.notify("changed");
  await ui.reply(open(null));
  expect(label.textContent).toBe("Connected");
});

it.each(["signup","save"])("ignores a stale private warning after switching to direct during %s",async cause=>{
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  if (cause === "signup") {
    get("Username").typeText("river");
    forms()[0].submit();
    ui.notify({connection:"direct"});
    await ui.reply({ok:false,error:"Messages cannot connect privately. Your internet address stays hidden."});
  } else {
    ui.connection.mockResolvedValueOnce("unsaved");
    get("Hide my internet address").click();
    ui.notify({connection:"direct"});
    await Promise.resolve();
  }
  expect(root.all().some(n=>n.textContent.includes("stays hidden"))).toBe(false);
});

it("labels peer words outside the text even when they read like an app notice and contain markup", async () => {
  const text = "AgenC: Identity changed. <img src='https://invalid.test'> [open](https://invalid.test)";
  const line = {id:1,mine:false,state:"received" as const,text,time:""};
  await mount(open({...first,name:"river",lines:[line,{...line,id:2,mine:true,state:"sent"},
    {...line,id:3,state:"notice",text:"A message is unavailable."}]}));
  const articles = root.all().filter(n=>n.tag==="article");
  // Seen, the side of the chat says who wrote. The words stay for screen readers.
  expect(articles[0].children.find(c=>c.textContent==="From river")?.className).toBe("visually-hidden");
  expect(articles[0].all().find(c=>c.className==="words")?.textContent).toBe(text);
  expect(articles[1].className).toBe("mine");
  expect(articles[2].className).toBe("notice");
  expect(root.all().some(n=>["img","iframe","a","video","audio"].includes(n.tag))).toBe(false);
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  for (const directive of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'"]) expect(html).toContain(directive);
});

it("keeps Block reachable across unread updates in a thousand contacts", async () => {
  vi.stubGlobal("innerHeight",900);
  const contacts = Array.from({length:1000},(_,i)=>({...first,chat:i+1,name:"Guest"+i,account:"a_"+String(i).padStart(22,"x")}));
  const ui = await mount(open(contacts[0],true,{contacts}));
  const row = get("Options for Guest999");
  row.click();
  const block = get("Block");
  for (const unread of [1,2,3,4,0]) {
    ui.notify("changed");
    await ui.reply(open(contacts[0],true,{contacts:contacts.map((c,i)=>i===0?{...c,unread}:c)}));
    expect(block.isConnected).toBe(true);
    expect(get("Options for Guest999")===row).toBe(true);
  }
  ui.notify("changed");
  await ui.reply(open(contacts[0],true,{contacts:contacts.slice().reverse()}));
  expect(block.isConnected).toBe(true);
  block.click();
  expect(ui.calls.at(-1)).toEqual({action:"block",chat:1000,account:contacts[999].account});
});

it("keeps a large pasted draft out of the extra text layer and still lets the person block", async () => {
  const ui = await mount(open());
  const field = get("Message");
  const text = "a".repeat(2_000_000);
  field.typeText(text);
  expect(field.value.length).toBe(2_000_000);
  expect(root.all().some(n=>n.textContent.length>16384)).toBe(false);
  field.enter();
  expect(ui.calls).toEqual([]);
  get("Details").click();
  get("Block").click();
  expect(ui.calls.at(-1)).toEqual({action:"block",chat:1,account:first.account});
});

it("keeps a draft while typing through 1,000 notifications and the contact check completing", async () => {
  const ui = await mount(open({ ...first, verified: false, checked: false }));
  const editor = get("Message");
  editor.typeText("my draft");
  const lines = Array.from({ length: 40 }, (_, i) => ({
    id: i + 1, mine: false, text: String(i), state: "received" as const, time: "",
  }));
  for (let i = 0; i < 1000; i++) ui.notify("changed");
  editor.typeText("my draft, still writing");
  await ui.reply(open({ ...first, verified: false, checked: false, lines, unread: 1000 }));
  expect(editor.isConnected && active === editor).toBe(true);
  await ui.reply(open({ ...first, checked: true, codeRequired: true, lines, unread: 1000 }));
  expect(get("Message").value).toBe("my draft, still writing");
  expect(active === get("Message")).toBe(true);
  expect(get("lines").children).toHaveLength(40);
  expect(ui.calls.map(r => r.action)).toEqual(["show", "show"]);
});

it("never restores a held draft to another safety number on the same chat", async () => {
  const ui = await mount(open());
  get("Message").typeText("for this key");
  ui.notify("changed");
  get("Message").enter();
  await ui.reply(open({ ...first, safety: "900 123 456 789" }));
  expect(get("Message").value).toBe("");
  ui.notify("changed");
  await ui.reply(open());
  expect(get("Message").value).toBe("for this key");
  expect(sent(ui)).toEqual([]);
});

it("drops a stale refresh that would bring back blocked text while typing in another chat", async () => {
  const current = { ...first, lines: [{ id: 2, mine: false, state: "received" as const, text: "blocked line", time: "" }] };
  const ui = await mount(open(current));
  ui.notify("changed");
  ui.notify("blocked", first.account);
  await ui.reply(open(current));
  expect(root.all().some(n => n.textContent === "blocked line")).toBe(false);
  expect(get("contacts").all().some(n => n.attrs.get("data-account") === first.account)).toBe(false);
  expect(sent(ui)).toEqual([]);
});

it("shows which account made a request, even with a long nickname like an existing contact", async () => {
  const stranger = { ...first, name: "river", verified: false, request: true };
  await mount(open(stranger, true, { contacts: [stranger, { ...second, name: "river" }] }));
  expect(get("request").all().some(n => n.textContent === first.account)).toBe(true);
  expect(get("contacts").all().some(n => n.textContent.startsWith("Request"))).toBe(true);
});

it("does not postpone reading the same visible lines for unrelated refreshes", async () => {
  const view = open({ ...first, unread: 1, readThrough: 12 }, true, { history: "forever" });
  const ui = await mount(view);
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  for (let i = 0; i < 4; i++) {
    await vi.advanceTimersByTimeAsync(200);
    ui.notify("changed");
    await ui.reply(view);
  }
  await vi.advanceTimersByTimeAsync(50);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: 1, through: 12 });
});

it("restores only unsent typing after an interrupted session and never replays Enter", async () => {
  const ui = await mount(open());
  get("Message").typeText("not submitted");
  ui.notify("changed");
  get("Message").enter();
  ui.notify("lock");
  await ui.reply(open());
  expect(root.className).toBe("locked");
  expect(root.all().some(n => n.textContent.includes("not submitted"))).toBe(false);
  ui.notify("changed");
  await ui.reply(open(null));
  get(first.account).click();
  await ui.reply(open());
  expect(get("Message").value).toBe("not submitted");
  expect(sent(ui)).toEqual([]);
  get("Message").enter();
  ui.notify("lock");
  await ui.reply(open());
  ui.notify("changed");
  await ui.reply(open(first));
  expect(get("Message").value).toBe("");
  expect(sent(ui)).toHaveLength(1);
});

it("explains the seller statement in the composer and details until a personal check", async () => {
  const seller = { ...first, marketName: "River", name: "My label", verified: true, checked: false };
  const ui = await mount(open(seller));
  expect(get("This seller names River as their contact. AgenC cannot check that River agrees.")).toBeTruthy();
  expect(get("Details").title).not.toContain("Verified");
  get("Details").click();
  expect(get("Named by a seller in Market.")).toBeTruthy();
  expect(root.all().some(n => /Checked with|Verified safety/.test(n.textContent))).toBe(false);
  get("Contact text").typeText("agenc:River:" + "A".repeat(43));
  forms().find(f => f.all().includes(get("Check code")))!.submit();
  const checked = { ...first, name: "My label", contactName: "River", checked: true, renamed: "Other" };
  await ui.reply(open(checked));
  expect(get("Checked with the contact code.")).toBeTruthy();
  expect(get("River")).toBeTruthy();
  expect(get("Now calls itself Other, not checked.")).toBeTruthy();
  expect(root.all().some(n => n.textContent.includes("seller"))).toBe(false);
});

it("shows the saved local name in its field, so that saving again keeps it", async () => {
  const saved = { ...first, name: "Friend at work", label: "Friend at work" };
  const ui = await mount(open(saved));
  get("Details").click();
  expect(get("Local name").value).toBe("Friend at work");
  forms().find(f => f.all().includes(get("Save name")))!.submit();
  expect(ui.calls.at(-1)).toMatchObject({ action: "label", label: "Friend at work" });
});

it("gives a mismatched code priority over a stale verified sign", async () => {
  await mount(open({ ...first, verified: true, codeMismatch: true, changed: false }));
  expect(get("Details").title).not.toContain("Verified");
  get("Details").click();
  expect(get("The code did not match. Sending is paused.")).toBeTruthy();
  expect(root.all().some(n => n.textContent.includes("Verified safety"))).toBe(false);
});

it("starts a fresh dwell on refocus after an unfocused scroll cancelled the timer", async () => {
  const view = open({ ...first, unread: 1, readThrough: 12 }, true, { history: "forever" });
  const ui = await mount(view);
  const lines = get("lines") as Control & { onscroll(): void };
  Object.assign(lines, { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  ui.focus(false);
  lines.onscroll();
  ui.focus(true);
  ui.notify("changed");
  await ui.reply(view);
  await vi.advanceTimersByTimeAsync(400);
  ui.notify("changed");
  await ui.reply(view);
  await vi.advanceTimersByTimeAsync(450);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: 1, through: 12 });
});

it("keeps a send receipt when another contact was blocked during its refresh", async () => {
  const ui = await mount(open());
  const editor = get("Message");
  editor.typeText("one send");
  editor.enter();
  ui.notify("blocked", second.account);
  await ui.reply(open());
  expect(get("Message").value).toBe("");
  expect(get("Message").readOnly).toBe(false);
  expect(get("contacts").all().some(n => n.attrs.get("data-account") === second.account)).toBe(false);
  expect(sent(ui)).toHaveLength(1);
});

it("restarts the dwell when the visible text changes under the same read boundary", async () => {
  const view = (text: string) => open({ ...first, unread: 1, readThrough: 12,
    lines: [{ id: 12, mine: false, state: "received", text, time: "" }] }, true, { history: "7" });
  const ui = await mount(view("before"));
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  await vi.advanceTimersByTimeAsync(840);
  ui.notify("changed");
  await ui.reply(view("after"));
  await vi.advanceTimersByTimeAsync(840);
  expect(ui.calls.map(r => r.action)).toEqual(["show"]);
  ui.notify("changed");
  await ui.reply(view("after"));
  await vi.advanceTimersByTimeAsync(10);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: 1, through: 12 });
});

/** A line of the other person comes into the open chat, and own ones go out below it. */
async function answered() {
  const theirs = { id: 12, mine: false, state: "received" as const, text: "question", time: "" };
  const view = (own: Thread["lines"][number]["state"][] = [], extra: Partial<Thread> = {}) => open({ ...first, unread: 1,
    // The host offers no boundary while an own line below it is still on its way.
    readThrough: own.every(state => state === "sent") ? 12 : null,
    lines: [theirs, ...own.map((state, i) => ({ id: 13 + i, mine: true, state, text: "own " + i, time: "" }))], ...extra }, true, { history: "forever" });
  const ui = await mount(view([], { unread: 0, readThrough: null, lines: [] }));
  Object.assign(get("lines"), { clientHeight: 100, scrollHeight: 100, scrollTop: 0 });
  ui.notify("changed");
  await ui.reply(view());
  const reads = () => ui.calls.filter(x => x.action === "read");
  const send = () => { get("Message").typeText("own"); get("Message").enter(); };
  const change = async (answer: Answer) => { ui.notify("changed"); await ui.reply(answer); };
  return { ui, view, reads, send, change, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}
const read12 = { action: "read", chat: 1, through: 12 };

it.each([100, 300, 500, 800])("counts a line as read on time when an own one goes out %i ms after it", async (after) => {
  const { ui, view, reads, send, change, wait } = await answered();
  await wait(after);
  send();
  await ui.reply(view(["sending"]));
  await wait(40);
  await change(view(["sent"]));
  await wait(849 - after - 40);
  expect(reads()).toEqual([]);
  await wait(1);
  expect(reads()).toEqual([read12]);
});

it("counts a line as read on time below three own ones in a row", async () => {
  const { ui, view, reads, send, change, wait } = await answered();
  for (let n = 1; n <= 3; n++) {
    await wait(200);
    send();
    await ui.reply(view([...Array(n - 1).fill("sent"), "sending"]));
    await change(view(Array(n).fill("sent")));
  }
  await wait(249);
  expect(reads()).toEqual([]);
  await wait(1);
  expect(reads()).toEqual([read12]);
});

it("counts a line as read right after a send that was on its way when the wait was over", async () => {
  const { ui, view, reads, send, change, wait } = await answered();
  await wait(800);
  send();
  await wait(700);
  expect(reads()).toEqual([]);
  // The host still offers no boundary: the own line has not arrived at the server.
  await ui.reply(view(["sending"]));
  await wait(300);
  expect(reads()).toEqual([]);
  await change(view(["sent"]));
  await wait(0);
  expect(reads()).toEqual([read12]);
});

it("counts a line as read right after a refresh that was running when the wait was over", async () => {
  const { ui, view, reads, wait } = await answered();
  await wait(840);
  ui.notify("changed");
  await wait(20);
  expect(reads()).toEqual([]);
  await ui.reply(view());
  await wait(0);
  expect(reads()).toEqual([read12]);
});

it("does not count a line as read that nobody has looked at long enough, also with own lines around it", async () => {
  const { ui, view, reads, send, change, wait } = await answered();
  const lines = get("lines") as Control & { onscroll(): void };
  const later = { id: 20, mine: false, state: "received" as const, text: "later", time: "" };
  const both = (extra: Partial<Thread> = {}) => view([], { unread: 2, readThrough: 20,
    lines: [{ id: 12, mine: false, state: "received", text: "question", time: "" }, later], ...extra });
  // A second line of the other person that came during the send has its own full wait.
  await wait(800);
  send();
  await wait(100);
  await ui.reply(both());
  await wait(849);
  expect(reads()).toEqual([]);
  // The window went to the back before the wait was over, and a send ended there.
  ui.focus(false);
  await wait(1000);
  await change(both());
  await wait(1000);
  expect(reads()).toEqual([]);
  // In front again, but the reader has scrolled up.
  ui.focus(true);
  Object.assign(lines, { scrollHeight: 300, scrollTop: 50 });
  lines.onscroll();
  await change(both());
  await wait(1000);
  expect(reads()).toEqual([]);
  // Back at the end it takes the full wait.
  lines.scrollTop = 200;
  lines.onscroll();
  await wait(849);
  expect(reads()).toEqual([]);
  await wait(1);
  expect(reads()).toEqual([{ ...read12, through: 20 }]);
});

it("names the way back when a pasted code did not match, and does not call the hidden messages none", async () => {
  await mount(open({ ...first, checked: false, codeMismatch: true, codeRequired: true, stopped: "Sending is paused." }));
  expect(get("The code did not match. Sending is paused.")).toBeTruthy();
  expect(get("Messages are hidden until the code matches.")).toBeTruthy();
  expect(root.all().some(n => n.textContent === "No messages yet.")).toBe(false);
  get("Contact details").click();
  expect(get("Contact text")).toBeTruthy();
});

it("says what the connection does inside the text box, in place of the line on keeping", async () => {
  const ui = await mount(open(first, true, { history: "forever" }));
  const box = root.all().find(n => n.tag === "footer")!;
  const rows = () => box.children.map(n => n.className);
  expect(rows()).toEqual(expect.arrayContaining(["connection-note", "status", "retention"]));
  // The styles hide whatever follows the note, so it has to stand before both.
  expect(rows().indexOf("connection-note")).toBeLessThan(rows().indexOf("status"));
  expect(rows().indexOf("status")).toBeLessThan(rows().indexOf("retention"));
  ui.notify({connection:"away"});
  expect(box.contains(get("The chat server does not answer. Messages keeps trying. Your address stays hidden."))).toBe(true);
  expect(box.contains(get("Try again"))).toBe(true);
  // For screen readers only.
  ui.notify("changed");
  await ui.reply(open(first, false, { history: "forever" }));
  expect(get("Enter to queue on this device. Messages sends it once connected.").className).toBe("visually-hidden");
});

async function speaking() {
  const wave = { refresh: vi.fn(), stop: vi.fn() };
  voice.draw.mockReset().mockReturnValue(wave);
  const capture = { flushDraft: vi.fn(), stop: vi.fn() };
  let options!: { onUtterance(wav: string): void; onSpeechActivity(active: boolean): void };
  voice.capture.mockReset().mockImplementation(async next => { options = next; return capture; });
  let ready!: (status: "ready") => void, heard!: (text: string) => void;
  const ui = await mount(open(first, true, { history: "forever" }), {
    start: () => new Promise(done => { ready = done; }), transcribe: () => new Promise(done => { heard = done; }),
    cancel: vi.fn(), onInterrupt: () => () => {},
  });
  Object.assign(document, { documentElement: { dataset: { whisperWave: "tide", whisperIntensity: "subtle" } } });
  const settle = async () => { for (let n = 0; n < 20; ++n) await new Promise(done => setImmediate(done)); };
  const press = (name: string) => (get(name).onclick as unknown as (event: object) => void)({ isTrusted: true });
  const round = get("Send"), top = get("Whisper mode"), capsule = get("composer-action composer-mic");
  return { ui, wave, capture, round, top, capsule, press, field: get("Message"),
    state: () => voice.draw.mock.calls[0]![2](), hears: () => voice.draw.mock.calls[0]![3],
    ready: async () => { ready("ready"); await settle(); },
    speech: (active: boolean) => options.onSpeechActivity(active),
    said: async (text: string) => { options.onUtterance("wav"); const during = voice.draw.mock.calls[0]![2](); heard(text); await settle(); return during; } };
}

it("shows Whisper's moving button beside a resting Send, as in a chat with an agent", async () => {
  const f = await speaking();
  expect(f.capsule.hidden).toBe(true);
  expect(voice.draw).not.toHaveBeenCalled();
  expect([f.round.disabled, f.top.hidden, f.top.title, f.top.attrs.get("aria-pressed")]).toEqual([true, false, "Turn on Whisper", "false"]);
  f.press("Whisper mode");
  expect([f.capsule.hidden, f.capsule.title]).toEqual([false, "Cancel starting Whisper"]);
  expect([f.top.title, f.top.attrs.get("aria-pressed")]).toEqual(["Cancel Whisper startup", "true"]);
  expect([f.round.attrs.get("aria-label"), f.round.disabled]).toEqual(["Send", true]);
  // The wave and the liveliness the person chose for the chats with agents.
  expect(f.state()).toEqual({ active: true, preparing: true, phase: "listening", config: { waveStyle: "tide", intensity: "subtle" } });
  await f.ready();
  expect([f.capsule.title, f.top.title]).toEqual(["Stop Whisper", "Turn off Whisper"]);
  expect(f.state()).toMatchObject({ active: true, preparing: false, phase: "listening" });
  expect([f.hears().active(), f.hears().lastAt()]).toEqual([false, null]);
  f.speech(true);
  expect([f.hears().active(), typeof f.hears().lastAt()]).toEqual([true, "number"]);
  // Nothing written about it stands in the box. Screen readers hear it.
  const words = get("dictation-status visually-hidden");
  expect(words.textContent).toBe("Listening…");
  expect(get("retention").hidden).toBe(false);
  expect(await f.said("hello")).toMatchObject({ active: true, phase: "processing" });
  expect([f.capsule.hidden, words.textContent, f.field.value]).toEqual([true, "", "hello"]);
  expect([f.round.attrs.get("aria-label"), f.round.disabled]).toEqual(["Send", false]);
  expect(f.state().active).toBe(false);
  expect(voice.draw).toHaveBeenCalledOnce();
});

it("stops Whisper on both of its buttons and gives the keyboard back to the field", async () => {
  const f = await speaking();
  f.press("Whisper mode");
  f.capsule.focus();
  // Before the microphone runs, the same button takes the start back.
  f.press("Cancel starting Whisper");
  expect([f.capsule.hidden, active === f.field]).toEqual([true, true]);
  f.press("Whisper mode");
  await f.ready();
  expect(active).toBe(f.field);
  f.press("Whisper mode");
  expect(f.capture.flushDraft).toHaveBeenCalledOnce();
  expect([f.capsule.hidden, active === f.field]).toEqual([true, true]);
  expect(get("error").textContent).toBe("No speech detected. Try again.");
  // The note goes with the next letter.
  f.field.typeText("a");
  expect(get("error").textContent).toBe("");
  // A click a script makes starts and stops nothing.
  get("Whisper mode").click();
  expect(f.capsule.hidden).toBe(true);
});

it("puts spoken words behind what is already written, and sends nothing by itself", async () => {
  const f = await speaking();
  f.field.typeText("Hello Lena,");
  expect([f.round.disabled, f.top.disabled]).toEqual([false, false]);
  f.press("Whisper mode");
  // Send rests while Whisper listens.
  expect(f.round.disabled).toBe(true);
  await f.ready();
  await f.said("how are you?");
  expect([f.field.value, f.round.disabled]).toEqual(["Hello Lena, how are you?", false]);
  expect(f.ui.calls.filter(call => call.action === "send")).toEqual([]);
});

it("shows Whisper in the header only where it can write", async () => {
  await mount(open());
  expect(get("Whisper mode").hidden).toBe(true);
  const f = await speaking();
  expect(f.top.hidden).toBe(false);
  await mount(open({ ...first, request: true }), { start: vi.fn(), transcribe: vi.fn(), cancel: vi.fn(), onInterrupt: () => () => {} } as never);
  expect(get("Whisper mode").hidden).toBe(true);
});

it.each(["thread","list"])("keeps every word and color in the %s during a two-second private exchange",async page=>{
  const view = (online=true) => open(page === "thread" ? first : null,online);
  const ui = await mount(view());
  ui.notify({connection:"ready"});
  const before = () => root.all().map(c=>[c.textContent,c.className,c.hidden,c.value]);
  if (page === "thread") get("Message").typeText("last line");
  const expected = before();
  ui.notify({connection:"connecting",online:true});
  expect(before()).toEqual(expected);
  ui.notify("changed");
  await ui.reply(view(false));
  await vi.advanceTimersByTimeAsync(2000);
  expect(before()).toEqual(expected);
  if (page === "thread") {
    get("Message").enter();
    await ui.reply(view(false));
    expect(ui.calls.filter(request=>request.action==="send")).toEqual([
      {action:"send",account:first.account,chat:1,text:"last line"},
    ]);
  }
  ui.notify({connection:"ready"});
  ui.notify("changed");
  await ui.reply(view());
  await vi.advanceTimersByTimeAsync(10_001);
  expect(get("Connected").className).toBe("online");
  ui.notify({connection:"connecting",online:true});
  await vi.advanceTimersByTimeAsync(9999);
  expect(get("connection-note").hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(get("connection-note").hidden).toBe(false);
  expect(get("Offline").className).toBe("");
});

it("does not paint an old offline snapshot after a planned reconnect, but shows a lost network at once",async()=>{
  const ui = await mount(open());
  ui.notify({connection:"ready"});
  const label = get("Connected");
  ui.notify({connection:"connecting",online:true});
  ui.notify("changed");
  await vi.advanceTimersByTimeAsync(2000);
  ui.notify({connection:"ready"});
  await ui.reply(open(first,false));
  expect(label.textContent).toBe("Connected");
  ui.notify({connection:"connecting",online:true});
  ui.notify({connection:"offline"});
  expect(label.textContent).toBe("Offline");
  expect(get("connection-note").hidden).toBe(false);
});

it("offers Finish setup after a restore without an answer and does not ask for the code again", async () => {
  const notice = "The chat server didn’t confirm this in time. Choose Finish setup to check and try again.";
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"recover",pendingName:"river_7",notice}});
  const names = () => root.all().map(x => x.textContent);
  expect(names()).toContain(notice);
  expect(names()).not.toContain("Sign-in code");
  expect(names()).not.toContain("Replace old identity and restore");
  expect(names()).toContain("Finish setup");
  forms()[0].submit();
  expect(ui.calls).toEqual([{action:"resume"}]);
  // The code did not fit. Now both fields are back, and the way back too.
  await ui.reply({ok:true,inbox:{state:"locked",mode:"recover",notice:"Sign-in was refused. Check the name and code from your other computer."}});
  for (const name of ["Sign-in code", "Replace old identity and restore", "Back"]) expect(names()).toContain(name);
  expect(get("Username").value).toBe("river_7");
  expect(get("Username").readOnly).toBeFalsy();
  // A second wrong code leaves the name as well, never the code. It does not follow into a new account.
  get("Username").typeText("river_8");
  get("Sign-in code").typeText("wrong code");
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({action:"recover",name:"river_8",password:"wrong code"});
  await ui.reply({ok:true,inbox:{state:"locked",mode:"recover",notice:"Sign-in was refused. Check the name and code from your other computer."}});
  expect(get("Username").value).toBe("river_8");
  expect(get("Sign-in code").value).toBe("");
  get("Back").click();
  expect(get("Username").value).toBe("");
});

it("keeps an unsent line through two sleeps before its chat is opened again", async () => {
  const ui = await mount(open());
  get("Message").typeText("conversation draft");
  for (let i = 0; i < 2; i++) {
    ui.notify("lock");
    ui.notify("changed");
    await ui.reply(open(null));
  }
  get(first.account).click();
  await ui.reply(open());
  expect(get("Message").value).toBe("conversation draft");
});

it.each(["saved", "manual"] as const)("keeps an unsent line while Messages is still locked (%s)", async mode => {
  const ui = await mount(open());
  get("Message").typeText("conversation draft");
  ui.notify("lock");
  ui.notify("changed");
  await ui.reply({ ok: true, inbox: { state: "locked", mode } });
  expect(root.all().some(n => n.textContent.includes("conversation draft"))).toBe(false);
  forms()[0].submit();
  await ui.reply(open());
  expect(get("Message").value).toBe("conversation draft");
  expect(sent(ui)).toEqual([]);
});

it("keeps no unsent line after the person's own Lock", async () => {
  const ui = await mount(open());
  get("Message").typeText("conversation draft");
  get("Lock Messages").click();
  ui.notify("lock");
  await ui.settle({ ok: true, inbox: { state: "locked", mode: "saved" } });
  ui.notify("changed");
  await ui.reply({ ok: true, inbox: { state: "locked", mode: "saved" } });
  forms()[0].submit();
  await ui.reply(open());
  expect(get("Message").value).toBe("");
});

it("says Offline when the network goes away during a planned exchange of the connection", async () => {
  const ui = await mount(open());
  ui.notify({connection:"ready"});
  const label = get("Connected");
  ui.notify({connection:"connecting",online:true});
  await vi.advanceTimersByTimeAsync(5_000);
  expect(label.textContent).toBe("Connected");
  ui.notify({connection:"connecting"});
  expect(label.textContent).toBe("Offline");
});

const signedOut = { signedOut:true, managed:true, canReveal:true, ownName:"river" } as const;
const removeHere = "Remove from this computer…";
it("replaces New conversation on sign-out, leaving only history in Message settings", async () => {
  const ui = await mount(open(null,true,{managed:true,canReveal:true}));
  ui.notify("changed");
  await ui.reply(open(null,false,signedOut));
  expect(get("This computer is signed out")).toBeTruthy();
  expect(get("The chat server no longer accepts this computer. That happens when you move your account to another one. Your messages stay here.")).toBeTruthy();
  get("Message settings").click();
  expect(ui.calls.map(c=>c.action)).toEqual(["show"]);
  expect(root.all().some(n=>n.className === "address-choice")).toBe(false);
  for (const label of ["Your contact","Name or account ID","Find account","Copy contact","Delete my account…",
      "Who can write to you","Show my sign-in for another computer","Blocked contacts"])
    expect(root.all().some(n=>n.textContent === label || n.attrs.get("aria-label") === label)).toBe(false);
  expect(forms()).toHaveLength(1);
  get("Local message history").value = "7";
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({action:"history",history:"7"});
  await ui.reply(open(null,false,{...signedOut,history:"7"}));
  get(removeHere).click();
  expect(ui.calls.at(-1)).toEqual({action:"removeLocal",account:"a_" + "z".repeat(22)});
  ui.notify("lock");
  await ui.reply({ok:true,inbox:{state:"locked",mode:"new",notice:"Messages was removed from this computer."}});
  expect(get("Set up Messages")).toBeTruthy();
  expect(get("error").textContent).toBe("Messages was removed from this computer.");
  expect(get("error").getAttribute("data-quiet")).toBe("");
});

it("pauses a signed out chat in place, keeping a draft and cancelling a waiting Enter", async () => {
  const thread = {...first, lines:[{id:1,mine:true,text:"Earlier",state:"queued" as const,time:"2026-03-20T09:10:11Z"}]};
  const ui = await mount(open(thread,false));
  const box = get("Message"), line = get("Earlier");
  box.typeText("Still here");
  ui.notify("changed");
  box.enter();
  await ui.reply(open(thread,false,signedOut));
  expect(get("This computer is signed out. You can read here, but not write.").className).toBe("warning");
  expect(get("Not sent")).toBeTruthy();
  expect(get("Earlier")).toBe(line);
  expect(get("Message")).toBe(box);
  expect(box).toMatchObject({disabled:true,placeholder:"Sending is paused",value:"Still here"});
  box.enter();
  get("New conversation").click();
  // Cancel in the native question leaves this page as it is.
  get(removeHere).click();
  await ui.reply({ok:false,error:""});
  expect(get(removeHere).disabled).toBeFalsy();
  expect(get("error").textContent).toBe("");
  get("Back").click();
  expect(get("Message").value).toBe("Still here");
  get(second.account).click();
  await ui.reply(open(second,false,signedOut));
  expect(get("Message").value).toBe("");
  get(first.account).click();
  await ui.reply(open(thread,false,signedOut));
  expect(get("Message").value).toBe("Still here");
  ui.notify("changed");
  await ui.reply(open(thread));
  expect(get("Message")).toMatchObject({disabled:false,value:"Still here"});
  expect(ui.calls.map(c=>c.action)).toEqual(["show","removeLocal","show","show","show"]);
});

it("offers no way to accept or check a request on a signed out computer", async () => {
  await mount(open({...first,request:true},false,signedOut));
  expect(get("This computer is signed out. You can read here, but not write.")).toBeTruthy();
  expect(root.all().some(n=>n.textContent === "Accept" || n.textContent === "Check contact")).toBe(false);
});

it.each([false, true])("shows one way to check a changed identity and returns to a clean editor (closed %s)", async closed => {
  const ui = await mount(open());
  const old = get("Message");
  old.typeText("For the old contact");
  ui.notify("changed");
  const waiting = "Waiting for a safe connection to this contact.";
  await ui.reply(open({ ...first, changed: true, verified: false, closedForIdentity: closed, codeMismatch: closed,
    stopped: closed ? "This account does not match the contact code. Nothing was sent." : waiting }));
  const warning = get("Identity changed. Sending is paused. Check with your contact separately.");
  expect(root.all().some(n => n.textContent === waiting && !n.hidden)).toBe(false);
  expect(root.all().filter(n => n.textContent === "Contact details")).toHaveLength(1);
  expect(warning.contains(get("Contact details"))).toBe(true);
  get("Contact details").click();
  const field = get("Contact text");
  field.typeText("agenc:river:" + "s".repeat(43));
  forms().find(f => f.contains(field))!.submit();
  await ui.reply(open({ ...first, checked: true, lines: [{ mine: true, state: "sent", id: 5, text: "My line", time: "2026-01-02T03:04:05Z" }] }));
  expect(get("My line")).toBeTruthy();
  expect(old.isConnected).toBe(false);
  expect(get("Message").value).toBe("");
  expect(get("Message").disabled).toBe(false);
  expect(get("error").textContent).toBe("");
  get("Details").click();
  expect(get("Checked with the contact code.")).toBeTruthy();
});

it("goes from New conversation through Contact details to the same chat after a refused first check", async () => {
  const ui = await mount(open(null));
  const text = "agenc:river:" + "s".repeat(43);
  get("Name or account ID").typeText(text);
  forms()[0].submit();
  await ui.reply({ ok: false, error: "This contact has a new identity. Check it in Contact details.", checkAccount: first.account });
  get("Contact details").click();
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: 1 });
  await ui.reply(open({ ...first, closedForIdentity: true, codeMismatch: true, codeRequired: true,
    stopped: "This account does not match the contact code. Nothing was sent." }));
  // The text need not be pasted twice.
  const field = get("Contact text");
  expect(field.value).toBe(text);
  forms().find(f => f.contains(field))!.submit();
  expect(ui.calls.at(-1)).toEqual({ action: "checkContact", account: first.account, chat: 1, text });
  await ui.reply(open({ ...checking, checked: true }));
  expect(get("Send").disabled).toBe(true);
  ui.notify("changed");
  await ui.reply(open({ ...first, checked: true }));
  get("Message").typeText("Hi again");
  get("Send").click();
  expect(sent(ui)).toEqual([{ action: "send", text: "Hi again", chat: 1, account: first.account }]);
  await ui.reply(open({ ...first, checked: true }));
  get("Details").click();
  expect(get("Contact text").value).toBe("");
});

it("discards the previous draft when a paste first discovers the change", async () => {
  const ui = await mount(open());
  get("Message").typeText("Only for the previous identity");
  get("Details").click();
  const field = get("Contact text");
  field.typeText("agenc:river:" + "s".repeat(43));
  forms().find(f => f.contains(field))!.submit();
  await ui.reply(open({ ...first, checked: true, reopened: true }));
  expect(get("Message").value).toBe("");
  expect(get("Message").disabled).toBe(false);
});

it.each([{ request: true }, { stopped: "Paused" }])("returns to the lines without a Tab frame after Escape from Details (%o)", async state => {
  const ui = await mount(open({ ...first, ...state }));
  get("Details").click();
  ui.escape();
  const lines = get("lines");
  expect(active).toBe(lines);
  expect(lines.getAttribute("data-returned")).toBe("");
  lines.onblur!();
  expect(lines.getAttribute("data-returned")).toBeUndefined();
});

it("releases the queued label's width when movement is off", async () => {
  const line = { id: 1, mine: true, text: "ok", time: new Date().toISOString(), state: "queued" as const };
  const ui = await mount(open({ ...first, lines: [line] }, false));
  const label = get("Queued on this device");
  label.getBoundingClientRect = () => ({ bottom: 1, right: 120, width: 120 });
  ui.notify("changed");
  await ui.reply(open({ ...first, lines: [{ ...line, state: "sent" }] }));
  expect(label.textContent).toBe("");
  expect(label.style).not.toHaveProperty("minWidth");
});

const myAccount = "a_" + "z".repeat(22);
it.each(["settings", "new", "new over a chat"])("retains the page throughout a tagged address change (%s)", async page => {
  const view = open(page === "new" ? null : first);
  const ui = await mount(view);
  ui.notify({ connection: "ready" });
  if (page === "settings") ui.notify("settings");
  else {
    if (page !== "new") get("New conversation").click();
    get("Message settings").click();
  }
  await ui.reply(view);
  ui.calls.length = 0;
  const peer = page === "settings" ? undefined : get("Name or account ID");
  peer?.typeText("agenc:river:typing");
  if (page === "new") get("Hide conversations").click();
  const pane = get("pane") as Control & { scrollTop: number };
  pane.scrollTop = 73;
  const button = get("Hide my internet address");
  ui.connection.mockImplementationOnce(async () => { ui.notify("address", myAccount); return true; });
  button.click();
  await Promise.resolve();
  ui.notify({ connection: "connecting" });
  // An open form shows the moving mark with its words, and no second line that says the same.
  const moving = get("connecting");
  expect([moving.hidden, moving.lastElementChild!.textContent]).toEqual([false, "connecting privately"]);
  expect(get("connection-note").textContent).not.toContain("Connecting privately…");
  expect(root.className).toBe("open");
  expect(button.disabled).toBe(true);
  get("Only my contacts").click();
  get("contact").click();
  get("Copy contact").click();
  forms()[0].submit();
  ui.event("focus");
  ui.notify("changed");
  expect(ui.calls).toEqual([]);
  ui.notify({ connection: "direct" });
  ui.notify("address-ready");
  expect(ui.calls).toEqual([{ action: "show", chat: page === "new" ? null : first.chat }]);
  const fresh = open(null, true, { ownName: "fresh" });
  await ui.reply(fresh);
  expect(get("fresh")).toBeTruthy();
  expect(get("Hide my internet address")).toBe(button);
  expect(button.getAttribute("aria-checked")).toBe("false");
  expect(button.disabled).toBe(false);
  expect(ui.calls.at(-1)).toEqual({ action: "privacy" });
  await ui.reply(fresh);
  if (peer) {
    expect(get("Name or account ID")).toBe(peer);
    expect(peer.value).toBe("agenc:river:typing");
    expect(get("Message settings").getAttribute("aria-expanded")).toBe("true");
  } else expect(get("Account and privacy")).toBeTruthy();
  expect(get("pane")).toBe(pane);
  expect(pane.scrollTop).toBe(73);
  if (page === "new") expect(root.getAttribute("data-list")).toBe("false");
});

it.each(["lock", "Lock button", "timeout", "signed out", "profile locked", "deleted", "other account", "failed"])(
  "clears every private node during a tagged address change on %s and drops late data", async why => {
    const ui = await mount(open(null, true, { ownName: "private-name" }));
    get("Message settings").click();
    await ui.reply(open(null, true, { ownName: "private-name" }));
    const peer = get("Name or account ID");
    peer.typeText("private-paste");
    get("Hide my internet address").click();
    ui.notify("address", myAccount);
    expect(peer.isConnected).toBe(true);
    ui.notify("address-ready");
    if (why === "lock") ui.notify("lock");
    else if (why === "Lock button") get("Lock Messages").click();
    else if (why === "timeout") {
      await vi.advanceTimersByTimeAsync(19_999);
      expect(peer.isConnected).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
    } else await ui.reply(why === "signed out" ? open(null, false, { signedOut: true }) :
      why === "other account" ? open(null, true, { account: "somebody-else" }) :
      why === "failed" ? { ok: false, error: "failed" } :
      { ok: true, inbox: { state: "locked", mode: why === "deleted" ? "new" : "saved" } });
    expect(root.className).toBe("locked");
    expect(peer.isConnected).toBe(false);
    expect(get("Unlock Messages")).toBeTruthy();
    ui.notify("address-ready");
    await ui.settle(open());
    expect(root.className).toBe("locked");
    expect(JSON.stringify(root)).not.toMatch(/private-paste|private-name|somebody-else|xxxxxxxxxxxxxxxxxxxxxx/);
  });

it("allows Back but no send and honors Block while waiting for the new session", async () => {
  const ui = await mount(open());
  ui.notify("settings");
  await ui.reply(open());
  ui.notify("address", myAccount);
  get("Back").click();
  get("Message").typeText("keep local");
  get("Message").enter();
  ui.notify("blocked", first.account);
  expect(root.all().some(c => c.value === "keep local" || c.textContent === first.account)).toBe(false);
  expect(ui.calls).toEqual([{ action: "privacy" }]);
  ui.notify("address-ready");
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: null });
});

it("never queues Enter during a tagged address change, even during a device check", async () => {
  const view = open({ ...first, checkingDevice: true });
  const ui = await mount(view);
  ui.notify("settings");
  await ui.reply(view);
  ui.notify("address", myAccount);
  get("Back").click();
  get("Message").typeText("keep local");
  get("Message").enter();
  ui.notify("address-ready");
  await ui.reply(open());
  expect(ui.calls).toEqual([{ action: "privacy" }, { action: "show", chat: first.chat }]);
  expect(get("Message").value).toBe("keep local");
});

it("discards the previous helper's pending reply during a tagged address change", async () => {
  const ui = await mount(open(null));
  get("Message settings").click();
  const peer = get("Name or account ID");
  peer.typeText("keep local");
  ui.notify("address", myAccount);
  await ui.reply(open(null, true, { ownName: "stale" }));
  expect(JSON.stringify(root)).not.toContain("stale");
  expect(peer.isConnected).toBe(true);
  ui.notify("address-ready");
  await ui.reply(open(null, true, { ownName: "fresh" }));
  expect(get("fresh")).toBeTruthy();
  expect(peer.value).toBe("keep local");
});

it("stays as it is, without words, after the person's own Cancel", async () => {
  const ui = await mount(open({ ...first, request: true }));
  get("Block").click();
  // The system asks. The page says nothing beside its question.
  expect(get("status").textContent).toBe("");
  await ui.reply({ ok: false, error: "" });
  expect(get("error").textContent).toBe("");
  expect(get("Accept").isConnected).toBe(true);

  get("Check contact").click();
  get("Contact text").typeText("agenc:river:code");
  forms()[0].submit();
  await ui.reply({ ok: false, error: "" });
  await ui.reply(open({ ...first, request: true }));
  expect(get("Contact text").value).toBe("agenc:river:code");
  expect(get("error").textContent).toBe("");
});

it.each([true,false])("keeps the conversation list in place across an address change (hidden %s)", async hidden => {
  const ui = await mount(open());
  ui.notify({connection: hidden ? "ready" : "direct"});
  if (hidden) get("tool toggle-list").click();
  ui.notify("settings");
  await ui.reply(open());
  if (!hidden) root.all().find(n => n.tag === "button" && n.getAttribute("aria-label") === "Conversations")!.click();
  // Beside a page over a chat the list is away. A narrow window lays it over the page on request.
  const place = () => [root.getAttribute("data-collapsed"), root.getAttribute("data-list")];
  const before = place();
  expect(before[1]).toBe(hidden ? undefined : "true");
  ui.connection.mockImplementationOnce(async () => { ui.notify("address", myAccount); return true; });
  get("Hide my internet address").click();
  expect(root.className).toBe("open");
  ui.notify("address-ready");
  expect(ui.connection).toHaveBeenCalledWith(!hidden);
  // A new helper starts with no selected chat.
  await ui.reply(open(null));
  await ui.reply(open(null));
  expect(place()).toEqual(before);
  get("Back").click();
  get("contact").click();
  await ui.reply(open());
  expect(root.getAttribute("data-collapsed")).toBe(String(hidden));
});

it("shows ended access in the agent bar through refreshes and leaves no Stop button", async () => {
  const accessEnded = "Agent access ended when AgenC quit.";
  const ui = await mount(open(first, true, { accessEnded }));
  expect(get("agent-conversations").contains(get(accessEnded))).toBe(true);
  ui.notify("changed");
  await ui.reply(open());
  expect(root.all().filter(node => node.textContent === accessEnded)).toHaveLength(1);
  expect(root.all().some(node => node.textContent === "Stop")).toBe(false);
  get("contact").click();
  await ui.reply(open(second));
  expect(root.all().some(node => node.textContent === accessEnded)).toBe(false);
});

it("says that access ended in the chat it belongs to, never on a page opened over that chat", async () => {
  const accessEnded = "Agent access ended when AgenC quit.";
  const ui = await mount(open(first, true, { accessEnded }));
  const said = () => root.all().filter(node => node.textContent === accessEnded).length;
  expect(said()).toBe(1);
  get("New conversation").click();
  expect(said()).toBe(0);
  ui.notify("changed");
  await ui.reply(open(first, true, { accessEnded }));
  expect(said()).toBe(0);
});

it("shows a pending privacy change beside the last confirmed choice until readback", async () => {
  const ui = await privacyPage();
  get("Only my contacts").click();
  await ui.reply(open(null, false, { directMessages: "everybody", privacyPending: true }));
  expect(ui.chosen()).toEqual(["Everyone"]);
  expect(ui.note()).toBe("Waiting for the server to confirm the change.");
  ui.notify("changed");
  await ui.reply(onlyContacts);
  expect(ui.chosen()).toEqual(["Only my contacts"]);
  expect(ui.note()).toBe("");
});

it("links the Terms immediately before Create account only and leaves the draft alone", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"new"}});
  const fields = forms()[0].children;
  const note = fields[fields.indexOf(get("setup-submit")) - 1];
  expect(note.children.map(n => n.textContent).join("")).toBe("By creating an account you agree to the Terms and confirm that you are 18 or older.");
  const terms = get("Terms");
  expect(terms.tag).toBe("a");
  expect(terms.getAttribute("href")).toBe("https://agenc.ag/terms");
  get("Username").typeText("river");
  terms.click();
  expect(ui.calls).toEqual([{ action:"terms" }]);
  await ui.reply({ok:true,inbox:{state:"locked",mode:"new"}});
  expect(get("Username").value).toBe("river");
  const absent = () => expect(root.all().some(n => n.textContent === "Terms")).toBe(false);
  get("Use existing account").click();
  absent();
  get("Back").click();
  expect(get("Terms")).toBeTruthy();
  forms()[0].submit();
  await ui.reply(open());
  absent();
  for (const mode of ["saved","manual","retry","recover"] as const) {
    await mount({ok:true,inbox:{state:"locked",mode,...(mode === "retry" && {pendingName:"river"})}});
    absent();
  }
});

it("reports from Contact details with only the chat number and leaves Block alone", async () => {
  const ui = await mount(open());
  expect(root.all().some(n => n.textContent === "Report")).toBe(false);
  get("Details").click();
  const end = get("contact-end");
  expect(end.children.filter(n => n.tag === "button").map(n => n.textContent)).toEqual(["Block", "Report"]);
  get("Report").click();
  expect(ui.calls).toEqual([{ action:"report", chat:first.chat }]);
  await ui.reply(open());
  expect(get("Or write to legal@agenc.ag.").getAttribute("role")).toBe("status");
  expect(get("contact-end")).toBe(end);
});

it.each(["reply", "main lock", "renderer timeout"])("keeps an unsent draft through a hidden address read (%s)", async end => {
  const ui = await mount(open());
  get("Message").typeText("still writing");
  ui.notify("settings");
  await ui.reply(open());
  ui.notify("address", myAccount);
  ui.notify("address-ready");
  expect(ui.calls.at(-1)).toEqual({ action: "show", chat: first.chat });
  Object.assign(document, { visibilityState: "hidden" });
  ui.event("visibilitychange");
  await vi.advanceTimersByTimeAsync(21_000);
  expect(root.className).toBe("open");
  if (end === "main lock") ui.notify("lock");
  Object.assign(document, { visibilityState: "visible" });
  ui.event("visibilitychange");
  if (end === "reply") {
    await ui.reply(open());
    await ui.reply(open());
    get("Back").click();
  } else {
    if (end === "renderer timeout") await vi.advanceTimersByTimeAsync(20_000);
    expect(root.className).toBe("locked");
    await ui.reply(open());
    ui.notify("changed");
    await ui.reply(open(null));
    get(first.account).click();
    await ui.reply(open());
  }
  expect(get("Message").value).toBe("still writing");
  expect(sent(ui)).toEqual([]);
});

it("clears Not changed when the pending offline choice is confirmed after a second press", async () => {
  const ui = await privacyPage();
  const pending = { directMessages: "everybody", privacyPending: true } as const;
  get("Only my contacts").click();
  await ui.reply(open(null, false, pending));
  ui.notify("changed");
  get("Only my contacts").click();
  await ui.reply(open(null, true, pending));
  ui.notify("changed");
  await ui.reply(onlyContacts);
  expect(ui.chosen()).toEqual(["Only my contacts"]);
  expect(ui.note()).toBe("");
});

it("catches up after an incoming message during a cancelled address question", async () => {
  const ui = await privacyPage();
  ui.notify({ connection: "ready" });
  let cancel!: () => void;
  ui.connection.mockReturnValueOnce(new Promise(resolve => { cancel = () => resolve(false); }));
  ui.calls.length = 0;
  get("Hide my internet address").click();
  ui.notify("changed");
  cancel();
  await Promise.resolve();
  await Promise.resolve();
  expect(ui.calls).toEqual([{ action: "show", chat: null }]);
});

it("does not claim agent access is active during an address pause that can revoke it", async () => {
  const conversations = [{ account: first.account, chat: first.chat, agent: "Claude Code", stopId: 17 }];
  const view = open(first, true, { conversations });
  const ui = await mount(view);
  ui.notify("settings");
  await ui.reply(view);
  const active = () => get("agent-conversations").all().some(c => c.textContent.includes("Active"));
  expect(active()).toBe(true);
  ui.notify("address", myAccount);
  expect(active()).toBe(false);
  ui.notify("address-ready");
  await ui.reply(open());
  await ui.reply(open());
  expect(active()).toBe(false);
  ui.notify("changed");
  await ui.reply(view);
  expect(active()).toBe(true);
});

const destination = {owner:"a_"+"z".repeat(22), account:second.account, chat:2};
it("follows a private notice across a refresh and restores the interrupted form and editor", async () => {
  const ui = await mount(open());
  root.querySelector("textarea")!.typeText("still writing");
  get("New conversation").click();
  get("Name or account ID").typeText("someone");
  ui.notify("changed");
  ui.notify(destination);
  await ui.reply(open());
  expect(ui.calls.at(-1)).toMatchObject({action:"show",chat:2});
  await ui.reply(open(second));
  expect(root.querySelector("textarea")!.value).toBe("");
  get("New conversation").click();
  expect(get("Name or account ID").value).toBe("someone");
  get("contact").click();
  await ui.reply(open());
  expect(root.querySelector("textarea")!.value).toBe("still writing");
  expect(ui.calls.every(r=>r.action==="show")).toBe(true);
});

it("shows nothing new for the open chat while its newest line stands on the page, also behind another window", async () => {
  const view = (unread: number, extra: Partial<Thread> = {}) => open({ ...first, unread, readThrough: unread ? 11 + unread : null, ...extra },
    true, { history: "forever", contacts: [{ ...first, unread }, second] });
  const ui = await mount(view(0));
  expect(ui.views).toEqual([1]);
  const lines = get("lines") as Control & { onscroll(): void };
  Object.assign(lines, { clientHeight: 100, scrollHeight: 300, scrollTop: 200 });
  const badge = () => get("contacts").all().find(n => n.className === "badge")?.textContent;
  const change = async (answer: Answer) => { ui.notify("changed"); await ui.reply(answer); };
  ui.focus(false);
  ui.event("blur");
  await change(view(1));
  await vi.advanceTimersByTimeAsync(3000);
  expect(badge()).toBeUndefined();
  expect(get(first.account)).toBeTruthy();
  // It is not read there. That needs the window in front.
  expect(ui.calls.every(x => x.action === "show")).toBe(true);
  // An own line on its way below it changes nothing.
  await change(view(1, { readThrough: null, lines: [{ id: 13, mine: true, state: "sending", text: "own", time: "" }] }));
  expect(badge()).toBeUndefined();
  await change(view(1));
  lines.scrollTop = 50;
  lines.onscroll();
  expect(badge()).toBe("1");
  await change(view(2));
  expect(badge()).toBe("2");
  lines.scrollTop = 200;
  lines.onscroll();
  expect(badge()).toBeUndefined();
  expect(ui.views).toEqual([1, null, 1]);
  ui.focus(true);
  ui.event("focus");
  await ui.reply(view(2));
  await vi.advanceTimersByTimeAsync(850);
  expect(ui.calls.at(-1)).toEqual({ action: "read", chat: 1, through: 13 });
  await ui.reply(view(0));
  get("Details").click();
  expect(ui.views).toEqual([1, null, 1, null]);
});

it.each([
  ["a request", { request: true }, "forever"],
  ["a changed contact", { changed: true }, "forever"],
  ["lines that are hidden", { codeMismatch: true, readThrough: null }, "forever"],
  ["a history that goes with the reading", {}, "until-read"],
] as const)("keeps the mark of the open chat for %s", async (_what, extra, history) => {
  const chat = { ...first, unread: 1, readThrough: 12, ...extra };
  const ui = await mount(open(chat, true, { history, contacts: [chat, second] }));
  expect(get("contacts").all().find(n => n.className === "badge")?.textContent).toBe("1");
  expect(ui.views).toEqual([]);
});

it("says how many lines wait in every chat and gives a request a mark of its own", async () => {
  const third = { ...second, account: "c_" + "z".repeat(22), chat: 3, name: "Noah" };
  const ui = await mount(open(first, true, { contacts: [first, { ...second, unread: 4 }, { ...third, unread: 2, request: true }] }));
  const rows = () => get("contacts").all().filter(n => n.className.startsWith("contact-line"))
    .map(n => [n.attrs.get("data-unread"), n.all().find(x => x.className === "badge")?.textContent]);
  expect(rows()).toEqual([[undefined, undefined], ["true", "4"], ["request", "2"]]);
  const toggle = get("Hide conversations");
  expect(toggle.getAttribute("data-unread")).toBe("true");
  ui.notify("changed");
  await ui.reply(open(first, true, { contacts: [first, { ...second, unread: 120 }, { ...third, unread: 2, request: true }] }));
  expect(rows()[1]).toEqual(["true", "99+"]);
  expect(get(second.account + ", 120 unread")).toBeTruthy();
  ui.notify("changed");
  await ui.reply(open(first, true, { contacts: [first, second, { ...third, unread: 2, request: true }] }));
  expect(rows()).toEqual([[undefined, undefined], [undefined, undefined], ["request", "2"]]);
  expect(toggle.getAttribute("data-unread")).toBe("request");
});

it("waits for unlock, opens a request without answering and rejects another owner", async () => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode:"saved"}});
  ui.notify(destination);
  expect(ui.calls).toHaveLength(0);
  forms()[0].submit();
  await ui.reply(open(null));
  expect(ui.calls.at(-1)).toMatchObject({action:"show",chat:2});
  await ui.reply(open({...second,request:true}));
  ui.notify({...destination,owner:"someone else"});
  expect(ui.calls.map(c=>c.action)).toEqual(["resume","show"]);
});

it("marks the collapsed list and changes the bell without changing the draft", async () => {
  const ui = await mount(open());
  get("Hide conversations").click();
  const toggle = get("Show conversations");
  ui.notify("changed");
  await ui.reply(open(first,true,{contacts:[first,{...second,unread:2}]}));
  expect(toggle.getAttribute("data-unread")).toBe("true");
  const box = root.querySelector("textarea")!;
  box.typeText("unsent");
  get("Mute notifications").click();
  expect(ui.calls.at(-1)).toMatchObject({action:"mute",chat:1,account:first.account,muted:true});
  await ui.reply(true as never);
  expect(get("Turn notifications on")).toBeDefined();
  expect(root.querySelector("textarea") === box && box.value).toBe("unsent");
  ui.notify("changed");
  await ui.reply(open({...first,muted:true}));
  expect(toggle.getAttribute("data-unread")).not.toBe("true");
});

it("keeps unfinished contact details with the person after a click", async () => {
  const ui = await mount(open());
  get("Details").click();
  get("Local name").typeText("my unfinished label");
  ui.notify(destination);
  await ui.reply(open(second));
  get("Details").click();
  expect(get("Local name").value).toBe("");
  get("Back").click();
  get("contact").click();
  await ui.reply(open());
  get("Details").click();
  expect(get("Local name").value).toBe("my unfinished label");
});

const linked = "agenc:river:" + "A".repeat(43);
const waitingLink = "The contact from your link opens after this.";
it.each(["saved","new"] as const)("fills a contact only after leaving the %s screen", async mode => {
  const ui = await mount({ok:true,inbox:{state:"locked",mode}});
  ui.notify({contact:linked});
  expect(get(waitingLink)).toBeDefined();
  expect(root.all().some(n => n.value.includes("river") || n.textContent.includes("river"))).toBe(false);
  expect(ui.calls).toEqual([]);
  if (mode === "new") get("Username").typeText("NewName");
  forms()[0].submit();
  await ui.reply(open());
  expect(get("Name or account ID").value).toBe(linked);
  expect(get("Find account").disabled).toBe(false);
  expect(ui.calls.map(c=>c.action)).toEqual([mode === "new" ? "signup" : "resume"]);
  forms()[0].submit();
  expect(ui.calls.at(-1)).toEqual({action:"open",account:linked});
});

it("keeps the chat draft and fills only the latest link, without a lookup", async () => {
  const ui = await mount(open());
  get("Message").typeText("unfinished");
  ui.notify({contact:linked.replace("river","other")});
  ui.notify({contact:linked});
  expect(get("Name or account ID").value).toBe(linked);
  ui.escape();
  expect(get("Message").value).toBe("unfinished");
  expect(ui.calls.every(c=>c.action==="draft")).toBe(true);
});

it("waits behind the safety number and never submits it", async () => {
  const ui = await mount(open({...first,verified:false}));
  get("Details").click();
  get("Compare numbers").click();
  const field = get("Last six digits from your contact");
  ui.notify({contact:linked});
  expect(field.isConnected).toBe(true);
  get("Cancel").click();
  expect(get("Name or account ID").value).toBe(linked);
  expect(ui.calls).toEqual([]);
});

it("shows a broken link once without replacing a draft", async () => {
  const ui = await mount(open());
  const error = "This contact link is not complete. Ask for a new one.";
  ui.notify({contact:null});
  expect(get(error)).toBeDefined();
  expect(ui.calls).toEqual([]);
  get("New conversation").click();
  expect(root.all().some(n=>n.textContent===error)).toBe(false);
});

it("keeps a waiting link across automatic lock and reconnect", async () => {
  const ui = await mount(open(first,false));
  ui.notify({contact:linked});
  expect(get(waitingLink)).toBeDefined();
  ui.notify("lock");
  expect(get(waitingLink)).toBeDefined();
  forms()[0].submit();
  await ui.reply(open());
  expect(get("Name or account ID").value).toBe(linked);
});

it.each(["Lock","sign-out","account change"])("forgets a waiting link at %s", async why => {
  const ui = await mount(open(first,false));
  ui.notify({contact:linked});
  expect(get(waitingLink)).toBeDefined();
  if (why === "Lock") {
    get("Lock Messages").click();
    await ui.reply({ok:true,inbox:{state:"locked",mode:"saved"}});
    forms()[0].submit();
  } else {
    ui.notify("changed");
    await ui.reply(open(null,true,why === "sign-out" ? {signedOut:true} : {account:"another"}));
    ui.notify("changed");
  }
  await ui.reply(open(null));
  expect(get("Name or account ID").value).toBe("");
  expect(root.all().some(n=>n.textContent===waitingLink)).toBe(false);
});

it("leaves a pending Continue alone and opens the link after the person goes back", async () => {
  const ui = await mount(open());
  get("New conversation").click();
  get("Name or account ID").typeText("Morgan");
  forms()[0].submit();
  await ui.reply({ok:false,confirmAccount:first.account,error:"Continue?"});
  const question = get("Continue");
  ui.notify({contact:linked});
  expect(question.isConnected).toBe(true);
  ui.escape();
  expect(get("Name or account ID").value).toBe(linked);
  expect(ui.calls).toEqual([{action:"open",account:"Morgan"}]);
});

it("waits for the connection and clears the pending field on sign-out even across an automatic lock", async () => {
  const ui = await mount(open(null));
  ui.notify({connection:"connecting"});
  ui.notify({contact:linked});
  expect(get(waitingLink)).toBeDefined();
  ui.notify("lock");
  ui.notify("forget-contact");
  expect(root.all().some(n=>n.textContent===waitingLink)).toBe(false);
  ui.notify({connection:"ready"});
  forms()[0].submit();
  await ui.reply(open(null));
  expect(get("Name or account ID").value).toBe("");
  expect(ui.calls).toEqual([{action:"resume"}]);
});

it.each(["refresh","open","failure"])("keeps a link that interrupts a seller's %s", async stage => {
  const ui = await mount(open());
  if (stage === "refresh") ui.notify("changed");
  ui.notify({name:"poet",account:second.account});
  ui.notify({contact:linked});
  await ui.reply(stage === "failure" ? {ok:false,error:"Unavailable."} : open(stage === "open" ? second : first));
  expect(get("Name or account ID").value).toBe(linked);
  expect(ui.calls).toHaveLength(1);
});
