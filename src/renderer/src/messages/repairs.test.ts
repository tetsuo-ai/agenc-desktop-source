import { afterEach, expect, it, vi } from "vitest";
import type { MessagesUpdate } from "../../../shared/messages.js";

vi.mock("../writingCursor.js", () => ({ drawWritingCursor: () => ({ refresh() {}, stop() {} }) }));

// A private page with no storage or helper. Exercise the renderer's event handlers
// here and leave measurements and native focus to the window tests.
let root: NodeStub, active: NodeStub | undefined;
class NodeStub {
  children: NodeStub[] = [];
  attrs = new Map<string,string>();
  style: Record<string,string> = {};
  value = "";
  textContent = "";
  className = "";
  hidden = false;
  disabled = false;
  onclick?: () => void;
  oninput?: () => void;
  onblur?: () => void;
  constructor(readonly tag: string) {}
  get isConnected() { return root.contains(this); }
  get lastElementChild() { return this.children.at(-1); }
  get childElementCount() { return this.children.length; }
  all(): NodeStub[] { return [this,...this.children.flatMap(n => n.all())]; }
  contains(n: NodeStub) { return this.all().includes(n); }
  append(...nodes: NodeStub[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: NodeStub[]) { this.children = nodes; }
  remove() { const p = root.all().find(n=>n.children.includes(this)); if (p) p.children.splice(p.children.indexOf(this),1); }
  insertBefore(n: NodeStub, next: NodeStub) { n.remove(); this.children.splice(this.children.indexOf(next),0,n); }
  setAttribute(k: string, v: string) { this.attrs.set(k,v); }
  getAttribute(k: string) { return this.attrs.get(k); }
  removeAttribute(k: string) { this.attrs.delete(k); if (k === "style") this.style = {}; }
  querySelector(selector: string) {
    if (selector === '[aria-controls="account-settings"]') return this.all().find(n => n.getAttribute("aria-controls")==="account-settings");
    return this.all().find(n => selector.split(", ").some(s => s === n.tag || s === "."+n.className ||
      (s === "textarea:enabled" && n.tag === "textarea" && !n.disabled)));
  }
  click() { if (!this.disabled) this.onclick?.(); }
  focus() { active = this; }
  add() {}
  getBoundingClientRect() { return { width:100, height:63, bottom:1, right:1 }; }
}
const get = (name: string) => root.all().find(n =>
  n.getAttribute("aria-label") === name || n.textContent === name || n.className === name)!;
const tick = () => vi.advanceTimersByTimeAsync(0);
const first = { chat:1, account:"peer", name:"River", safety:"123", unread:0, waiting:0, verified:true,
  changed:false, checkingDevice:false, stopped:"", readThrough:null, lines:[] };
async function mount(extra: object = {}) {
  vi.useFakeTimers();
  vi.resetModules();
  root = new NodeStub("main");
  active = undefined;
  let focused = true;
  let update!: (kind: MessagesUpdate, account?: string) => void;
  const events = new Map<string,(e: object)=>void>();
  const inbox = { state:"open", account:"me", history:"forever", current:{...first}, contacts:[first],
    online:true, restored:false, ...extra };
  const request = vi.fn(async (r: {action:string}): Promise<unknown> => {
    if (r.action === "report") return "Report\n\nAccount ID: peer";
    if (r.action === "draft") return true;
    return structuredClone({ ok:true, inbox });
  });
  vi.stubGlobal("document", { querySelector:()=>root, createElement:(tag:string)=>new NodeStub(tag),
    createElementNS:(_:string,tag:string)=>new NodeStub(tag), get activeElement(){return active;},
    hasFocus:()=>focused, visibilityState:"visible" });
  vi.stubGlobal("Option", class {});
  vi.stubGlobal("ResizeObserver", class { observe(){} disconnect(){} });
  vi.stubGlobal("window", { messages:{ request, subscribe(f:typeof update){update=f;} }, setTimeout, clearTimeout,
    addEventListener:(key:string, f:(e: object)=>void)=>events.set(key,f) });
  await import("./index.js");
  await tick();
  return { update, inbox, request, blur(){ focused=false; active?.onblur?.(); },
    escape(){ events.get("keydown")!({ key:"Escape", preventDefault(){} }); } };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("restores only as editable text and saves edits and clears without sending", async () => {
  const ui = await mount({ draft:"Unfinished" });
  const input = get("Message");
  expect(input.value).toBe("Unfinished");
  for (const text of ["Typing", ""]) {
    input.value = text;
    input.oninput!();
    expect(ui.request).toHaveBeenLastCalledWith({ action:"draft", owner:"me", account:"peer", chat:1, safety:"123", text });
  }
  ui.update("changed");
  await tick();
  expect(input.value).toBe("");
  expect(ui.request.mock.calls.some(([r])=>r.action==="send")).toBe(false);
  ui.update("lock");
  expect(input.isConnected).toBe(false);
});

it("says that a draft was not saved, and nothing when the chat is no longer open", async () => {
  const ui = await mount({ draft:"" });
  const input = get("Message"), answers: (boolean | undefined)[] = [undefined, false, undefined, true];
  const failed = "Could not save this draft. Check your keychain and disk space.";
  const said: boolean[] = [];
  for (const [n, answer] of answers.entries()) {
    ui.request.mockResolvedValueOnce(answer);
    input.value = "Line " + n;
    input.oninput!();
    await tick();
    said.push(root.all().some(node => node.textContent === failed));
  }
  expect(said).toEqual([false, true, true, false]);
});

it("opens connection settings without replacing the new conversation form during an outage", async () => {
  const ui = await mount({ current:null });
  const field = get("Name or account ID");
  field.value = "river";
  ui.update({ connection:"away" });
  get("Connection settings").click();
  await tick();
  expect(get("Name or account ID") === field).toBe(true);
  expect(get("Message settings").getAttribute("aria-expanded")).toBe("true");
});

it("keeps settings unfolded when the chat behind changes on the second address read", async () => {
  const ui = await mount();
  get("New conversation").click();
  get("Message settings").click();
  await tick();
  const field = get("Name or account ID");
  ui.update("address","me");
  ui.update("address-ready");
  await tick();
  ui.inbox.current.name = "Brook";
  ui.update("changed");
  await tick();
  expect(get("Name or account ID") === field).toBe(true);
  expect(get("Message settings").getAttribute("aria-expanded")).toBe("true");
});

it("reserves the agent row's place while reconnecting", async () => {
  const ui = await mount({ conversations:[{ ...first, agent:"AgenC", stopId:3 }] });
  ui.update("address","me");
  expect(get("agent-conversation").style.minHeight).toBe("63px");
});

it("shows the report as selectable text inside Contact details", async () => {
  await mount();
  get("Details").click();
  get("Report").click();
  await tick();
  expect(get("contact-end").all().some(n=>n.textContent === "Report\n\nAccount ID: peer")).toBe(true);
});

it("releases the queued stamp even when the animation never finishes", async () => {
  const line = { id:1, text:"hi", mine:true, time:"2026-03-20T09:10:11Z", state:"queued" };
  const ui = await mount({ online:false, current:{ ...first, lines:[line] } });
  window.getComputedStyle = () => ({getPropertyValue:()=>"180ms"}) as unknown as CSSStyleDeclaration;
  const label = get("Queued on this device");
  line.state = "sent";
  ui.update("changed");
  await tick();
  await vi.advanceTimersByTimeAsync(600);
  expect(label.style.minWidth).toBeUndefined();
});

it("keeps automatic focus unframed through a window blur after Escape from a request", async () => {
  const ui = await mount({ current:{ ...first, request:true } });
  get("Details").click();
  ui.escape();
  expect(active === get("lines")).toBe(true);
  ui.blur();
  expect(get("lines").getAttribute("data-returned")).toBe("");
});

it("uses the same ordered privacy choices on both pages", async () => {
  const ui = await mount({ current:null });
  get("Message settings").click();
  await tick();
  const choices = () => get("privacy-choices")?.children.map(n=>n.textContent);
  expect(choices()).toEqual(["Everyone", "Only my contacts"]);
  ui.update("settings");
  await tick();
  expect(choices()).toEqual(["Everyone", "Only my contacts"]);
});

it("restores a new conversation after an interrupted privacy choice only on the same account", async () => {
  const ui = await mount({ current:null });
  get("Message settings").click();
  await tick();
  get("Name or account ID").value = "river";
  get("Local message history").value = "7";
  get("Only my contacts").click();
  ui.update("lock");
  await tick();
  expect(get("Name or account ID")).toBeUndefined();
  ui.update("changed");
  await tick();
  expect(get("Name or account ID")?.value).toBe("river");
  expect(get("Local message history").value).toBe("7");
  expect(get("Message settings").getAttribute("aria-expanded")).toBe("true");
  ui.update("lock");
  ui.inbox.account = "another";
  ui.update("changed");
  await tick();
  expect(get("Name or account ID").value).toBe("");
  expect(ui.request.mock.calls.some(([r])=>r.action==="open")).toBe(false);
});

it("clears the editor on sign-out and reports an unfinished local cleanup", async () => {
  const ui = await mount({ draft:"Unfinished" });
  const input = get("Message");
  Object.assign(ui.inbox,{ signedOut:true, draft:"", draftWarning:true });
  ui.update("changed");
  await tick();
  expect(input.value).toBe("");
  expect(get("error").textContent).toContain("Could not clear the saved draft");
  Object.assign(ui.inbox,{ signedOut:false, draftWarning:false });
  ui.update("changed");
  await tick();
  expect(input.value).toBe("");
  expect(get("error").textContent).toBe("");
});

it("restores a draft only after the person answers a request on the same thread", async () => {
  const ui = await mount({ current:{ ...first, request:true } });
  expect(get("Message")).toBeUndefined();
  Object.assign(ui.inbox,{ current:first, draft:"Text from before the request" });
  get("Accept").click();
  await tick();
  expect(get("Message").value).toBe("Text from before the request");
  expect(ui.request.mock.calls.map(([r])=>r.action)).toEqual(["start","answer"]);
});
