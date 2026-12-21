import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "../../../../../tests/helpers/mini-dom.js";
import { JobConversation } from "./JobConversation.js";

const entries = [
  { author: "buyer", message: { id: "q1", kind: "question" as const, parent: null, body: "Which format do you want?" } },
  { author: "buyer", message: { id: "q2", kind: "question" as const, parent: null, body: "And by when?" } },
];

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function mount(onSend: ReturnType<typeof vi.fn>) {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  await act(async () => root.render(createElement(JobConversation, {
    entries, me: "me", deadline: 1_800_000_000_000, waiting: null, onSend,
  })));
  return { dom, root };
}

function buttons(dom: MiniDom, label: string) {
  return dom.document.querySelectorAll("button").filter(node => node.textContent.trim() === label);
}

async function click(node: { dispatchEvent(event: MiniEvent): boolean }) {
  await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
}

async function type(dom: MiniDom, text: string) {
  const field = dom.document.querySelector("textarea")!;
  await act(async () => {
    field.value = text;
    field.dispatchEvent(new MiniEvent("input"));
  });
}

function draft(dom: MiniDom) {
  return dom.document.querySelector("textarea")!.value;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the draft and reply parent when acknowledging another message", async () => {
  const ack = deferred();
  const onSend = vi.fn(() => ack.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Unsent reply text");
    await click(buttons(dom, "Reply")[0]!);
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
    await click(buttons(dom, "Acknowledge")[1]!);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("ack", "Acknowledged", "q2");
    // Edits typed while the acknowledgement is in flight survive too.
    await type(dom, "Unsent reply text, edited");
    await act(async () => { ack.resolve(); });
    expect(draft(dom)).toBe("Unsent reply text, edited");
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
    expect(buttonNamed(dom, "Send reply")).toBeDefined();
    expect(onSend).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the draft and reply parent when an acknowledgement fails, then retries", async () => {
  const first = deferred();
  const second = deferred();
  const onSend = vi.fn()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Still mine");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttons(dom, "Acknowledge")[1]!);
    await act(async () => { first.reject(new Error("offline")); });
    expect(dom.document.body.textContent).toContain("The message could not be sent. Retry while the job is open.");
    expect(draft(dom)).toBe("Still mine");
    expect(buttonNamed(dom, "Send reply")).toBeDefined();
    await click(buttons(dom, "Acknowledge")[1]!);
    await act(async () => { second.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenNthCalledWith(1, "ack", "Acknowledged", "q2");
    expect(onSend).toHaveBeenNthCalledWith(2, "ack", "Acknowledged", "q2");
    expect(draft(dom)).toBe("Still mine");
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
  } finally {
    await act(async () => root.unmount());
  }
});

it("preserves edits and a changed reply target made while a reply is sending", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "First version");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("reply", "First version", "q1");
    await type(dom, "First version, plus more");
    await click(buttons(dom, "Reply")[1]!);
    await act(async () => { send.resolve(); });
    expect(draft(dom)).toBe("First version, plus more");
    expect(dom.document.body.textContent).toContain("Replying to buyer: And by when?");
    expect(buttonNamed(dom, "Send reply")).toBeDefined();
    expect(onSend).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("preserves edits when the reply is cancelled while its send is in flight", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Sending this");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await type(dom, "Sending this, and a new thought");
    await click(buttonNamed(dom, "Cancel reply")!);
    await act(async () => { send.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("reply", "Sending this", "q1");
    expect(draft(dom)).toBe("Sending this, and a new thought");
    expect(buttonNamed(dom, "Ask a question")).toBeDefined();
    expect(buttonNamed(dom, "Share progress")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it("clears only the same submitted draft on a successful send", async () => {
  const onSend = vi.fn(async () => {});
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "A question");
    await click(buttonNamed(dom, "Ask a question")!);
    expect(onSend).toHaveBeenCalledWith("question", "A question", null);
    expect(draft(dom)).toBe("");
    await type(dom, "An answer");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    expect(onSend).toHaveBeenCalledWith("reply", "An answer", "q1");
    expect(draft(dom)).toBe("");
    expect(buttonNamed(dom, "Ask a question")).toBeDefined();
    expect(dom.document.body.textContent).not.toContain("Replying to");
    expect(onSend).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps draft and parent on a failed reply, then clears once on retry", async () => {
  const first = deferred();
  const second = deferred();
  const onSend = vi.fn()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Retry me");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await act(async () => { first.reject(new Error("offline")); });
    expect(draft(dom)).toBe("Retry me");
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
    expect(dom.document.body.textContent).toContain("The message could not be sent. Retry while the job is open.");
    await click(buttonNamed(dom, "Send reply")!);
    await act(async () => { second.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenNthCalledWith(1, "reply", "Retry me", "q1");
    expect(onSend).toHaveBeenNthCalledWith(2, "reply", "Retry me", "q1");
    expect(draft(dom)).toBe("");
    expect(buttonNamed(dom, "Ask a question")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
  }
});

it("cancelling a reply shows its target, keeps the text and sends nothing", async () => {
  const onSend = vi.fn(async () => {});
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Keep this text");
    await click(buttons(dom, "Reply")[1]!);
    expect(dom.document.body.textContent).toContain("Replying to buyer: And by when?");
    expect(buttonNamed(dom, "Ask a question")).toBeUndefined();
    await click(buttonNamed(dom, "Cancel reply")!);
    expect(draft(dom)).toBe("Keep this text");
    expect(dom.document.body.textContent).not.toContain("Replying to");
    expect(buttonNamed(dom, "Ask a question")).toBeDefined();
    expect(buttonNamed(dom, "Share progress")).toBeDefined();
    expect(onSend).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("target-only change in flight preserves unchanged text and new target", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Same text");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await click(buttons(dom, "Reply")[1]!);
    await act(async () => { send.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("reply", "Same text", "q1");
    expect(draft(dom)).toBe("Same text");
    expect(dom.document.body.textContent).toContain("Replying to buyer: And by when?");
  } finally { await act(async () => root.unmount()); }
});

it("same-target edited text in flight preserves text and target", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Version one");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await type(dom, "Version two");
    await act(async () => { send.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("reply", "Version one", "q1");
    expect(draft(dom)).toBe("Version two");
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
  } finally { await act(async () => root.unmount()); }
});

it("cancel-only in flight preserves unchanged text, context stays cancelled", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Unchanged");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await click(buttonNamed(dom, "Cancel reply")!);
    await act(async () => { send.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("reply", "Unchanged", "q1");
    expect(draft(dom)).toBe("Unchanged");
    expect(dom.document.body.textContent).not.toContain("Replying to");
    expect(buttonNamed(dom, "Ask a question")).toBeDefined();
  } finally { await act(async () => root.unmount()); }
});

it("edit away and back in flight still preserves draft and target", async () => {
  const send = deferred();
  const onSend = vi.fn(() => send.promise);
  const { dom, root } = await mount(onSend);
  try {
    await type(dom, "Round trip");
    await click(buttons(dom, "Reply")[0]!);
    await click(buttonNamed(dom, "Send reply")!);
    await type(dom, "Round trip!");
    await type(dom, "Round trip");
    await act(async () => { send.resolve(); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(draft(dom)).toBe("Round trip");
    expect(dom.document.body.textContent).toContain("Replying to buyer: Which format do you want?");
  } finally { await act(async () => root.unmount()); }
});
