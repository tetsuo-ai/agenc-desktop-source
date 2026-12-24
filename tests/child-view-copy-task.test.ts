import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildPart } from "../src/renderer/src/turnModel.js";
import { MiniEvent, buttonNamed, installMiniDom, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const TASK = `Summarize the example report:\n  1. read notes.txt\r\n\n\t2. "quote" <line> & stop ${"x".repeat(300)}\n`;

const child = (id: string, task: string): ChildPart => ({
  type: "child", id, callId: `call-${id}`, agent: { kind: "agenc", model: "example-model" }, task,
  prompt: "Example prompt that is not the task", state: "done", result: "Example output",
  usage: { total: 1234, mark: "reported" }, toolUses: 3,
} as ChildPart);

let dom: MiniDom;
let root: import("react-dom/client").Root;
let show: (part: ChildPart) => Promise<void>;
let act: typeof import("react").act;
let writes: string[];
let write: (text: string) => Promise<void>;
let closed: number;

beforeEach(async () => {
  writes = [];
  closed = 0;
  write = async () => {};
  vi.resetModules();
  dom = installMiniDom();
  // The Escape handler looks for open dialogs with a selector mini-dom does not parse; none is open here.
  dom.document.querySelector = () => null;
  vi.stubGlobal("HTMLElement", class {});
  dom.window.agenc = { clipboardWrite: (text: string) => { writes.push(text); return write(text); } };
  const React = await import("react");
  act = React.act;
  const { createRoot } = await import("react-dom/client");
  const { ChildView } = await import("../src/renderer/src/components/timeline/ChildView.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
  const onClose = () => { closed += 1; };
  show = async (part) => { await act(async () => { root.render(React.createElement(ChildView, { part, onClose })); }); };
  await show(child("one", TASK));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const button = () => buttonNamed(dom, "Copy task")!;
const status = () => dom.document.querySelectorAll('span[role="status"]')[0]!.textContent;
const send = async (node: MiniElement, event: MiniEvent) => { await act(async () => { node.dispatchEvent(event); }); };
const press = () => send(button(), new MiniEvent("click"));
function held() {
  let finish!: () => void;
  let fail!: () => void;
  const promise = new Promise<void>((resolve, reject) => { finish = resolve; fail = () => reject(new Error("denied")); });
  return { promise, finish, fail };
}

describe("copying a sub-agent's task", () => {
  it("is a native button right after the title, with no feedback before it is used", () => {
    expect(button().getAttribute("type")).toBe("button");
    const copy = button().parentElement!;
    const head = copy.parentElement!;
    const at = head.childNodes.indexOf(copy);
    expect((head.childNodes[at - 1] as MiniElement).getAttribute("class")).toBe("tl-child-view-title");
    expect(status()).toBe("");
  });

  it("writes the full multiline task exactly, without output, metadata or usage", async () => {
    await press();
    expect(writes).toEqual([TASK]);
    expect(status()).toBe("Copied");
  });

  it("falls back to the browser clipboard when the bridge has none", async () => {
    const writeText = vi.fn(async () => {});
    dom.window.agenc = {};
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await press();
    expect(writeText.mock.calls).toEqual([[TASK]]);
    expect(status()).toBe("Copied");
  });

  it("says when the write is rejected and succeeds on a retry", async () => {
    write = async () => { throw new Error("denied"); };
    await press();
    expect(status()).toBe("Copy failed");
    const retry = held();
    write = () => retry.promise;
    await press();
    expect(status()).toBe("");
    await act(async () => retry.finish());
    expect(status()).toBe("Copied");
    expect(writes).toEqual([TASK, TASK]);
  });

  it("starts one write at a time and keeps the button focusable", async () => {
    const pending = held();
    write = () => pending.promise;
    await press();
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(button().hasAttribute("disabled")).toBe(false);
    await press();
    expect(writes).toHaveLength(1);
    await act(async () => pending.finish());
    expect(button().getAttribute("aria-disabled")).toBe("false");
  });

  it.each(["finish", "fail"] as const)("drops a write that ends after the child changed (%s)", async (end) => {
    const pending = held();
    write = () => pending.promise;
    await press();
    await show(child("two", "Second example task"));
    expect(status()).toBe("");
    expect(button().getAttribute("aria-disabled")).toBe("false");
    await act(async () => pending[end]());
    expect(status()).toBe("");
    write = async () => {};
    await press();
    expect(writes).toEqual([TASK, "Second example task"]);
    expect(status()).toBe("Copied");
  });

  it("clears finished feedback when the child changes, even to one with the same task", async () => {
    await press();
    await show(child("two", TASK));
    expect(status()).toBe("");
    await press();
    await show(child("two", "Renamed example task"));
    expect(status()).toBe("");
  });

  it("keeps the focused button when the task text changes, and drops the earlier write", async () => {
    const pending = held();
    write = () => pending.promise;
    const before = button();
    before.focus();
    await press();
    await show(child("one", "Renamed example task"));
    // Compared as booleans: printing a mini-dom node in a failure crashes the worker.
    expect(button() === before).toBe(true);
    expect(dom.document.activeElement === before).toBe(true);
    expect(button().getAttribute("aria-disabled")).toBe("false");
    await act(async () => pending.finish());
    expect(status()).toBe("");
  });

  it("does not go back, and leaves Escape closing the view once", async () => {
    await press();
    expect(closed).toBe(0);
    button().focus();
    await send(button(), new MiniEvent("keydown", { key: "Enter" }));
    expect(closed).toBe(0);
    await send(button(), new MiniEvent("keydown", { key: "Escape" }));
    expect(closed).toBe(1);
  });
});
