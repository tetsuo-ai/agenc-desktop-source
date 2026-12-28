import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MiniEvent, buttonNamed, installMiniDom, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

type Message = { id: string; kind: "question" | "reply" | "progress" | "ack"; parent: string | null; body: string };
type Entry = { author: string; message: Message };
type Sent = Omit<Message, "id"> & { id: string };

const ME = "ExampleWorker111";
const question = (id: string, body: string, author = "ExampleBuyer111"): Entry =>
  ({ author, message: { id, kind: "question", parent: null, body } });
const CSV = question("q-csv", "Should the report be in CSV?");
const PDF = question("q-pdf", "Should the report be in PDF?");

let dom: MiniDom;
let root: import("react-dom/client").Root;
let act: typeof import("react").act;
let latest: Entry[];
let older: Entry[] | null;
let sent: Sent[];
let sendFails: boolean;
let holdSend: Promise<void> | null;

beforeEach(async () => {
  latest = [CSV, PDF];
  older = null;
  sent = [];
  sendFails = false;
  holdSend = null;
  vi.resetModules();
  dom = installMiniDom();
  dom.window.agenc = {
    marketCall: async (_key: string, params: { request: { action: string; message?: Sent; beforeEntry?: number } }) => {
      const { action, message, beforeEntry } = params.request;
      if (action === "send") {
        sent.push(message!);
        await holdSend;
        if (sendFails) return { ok: false, error: { message: "offline" } };
        return { ok: true, result: undefined };
      }
      if (beforeEntry !== undefined) return { ok: true, result: { deadline: 0, waiting: null, entries: older, beforeEntry: null } };
      return { ok: true, result: { deadline: 0, waiting: null, entries: latest, beforeEntry: older ? 7 : null } };
    },
  };
  const React = await import("react");
  act = React.act;
  const { createRoot } = await import("react-dom/client");
  const { ExchangeThread } = await import("../src/renderer/src/components/market/JobExchangePanels.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
  const job = { id: "job-1", role: "selling", parties: { workerWallet: ME } };
  await act(async () => {
    root.render(React.createElement(ExchangeThread, { job: job as never, refresh: () => undefined }));
  });
  await press("Read job conversation");
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function click(node: MiniElement | undefined) {
  expect(node).toBeDefined();
  expect(node!.hasAttribute("disabled")).toBe(false);
  await act(async () => { node!.dispatchEvent(new MiniEvent("click")); });
}
const press = (label: string) => click(buttonNamed(dom, label));
const all = (selector: string) => dom.document.querySelectorAll(selector);
const row = (body: string) => all("li").find(li => li.textContent.includes(body))!;
const within = (li: MiniElement, label: string) => li.querySelectorAll("button").find(b => b.textContent === label);
const replyTo = (body: string) => click(within(row(body), "Reply"));
const box = () => all("textarea")[0]!;
async function type(text: string) {
  await act(async () => { box().value = text; box().dispatchEvent(new MiniEvent("input")); });
}
const target = () => all("p.market-reply-target")[0];
const targetText = () => target()?.querySelector("span")?.textContent;
const marked = () => all('li[aria-current="true"]').map(li => li.querySelector("p")!.textContent);
const status = () => all('div[role="status"]')[0]!.textContent;
const sentAs = () => sent.map(({ kind, body, parent }) => [kind, body, parent]);
const GONE = "The question you were replying to is no longer shown. Your draft is kept.";

describe("replying to a job question", () => {
  it("shows which of two similar questions the reply targets", async () => {
    expect(target()).toBeUndefined();
    await replyTo("in PDF");
    expect(targetText()).toBe("Replying to: “Should the report be in PDF?”");
    expect(marked()).toEqual(["Should the report be in PDF?"]);
    expect(box().getAttribute("aria-describedby")).toBe(target()!.querySelector("span")!.getAttribute("id"));
    expect(sent).toEqual([]);
  });

  it("marks the row too when two excerpts read the same", async () => {
    const start = "Please confirm the layout of the quarterly report for the northern region before Friday: ";
    latest = [question("a", start + "CSV"), question("b", start + "PDF")];
    await press("Read job conversation");
    await replyTo("Friday: PDF");
    expect(targetText()).toBe(`Replying to: “${start.slice(0, 79)}…”`);
    expect(marked()).toEqual([start + "PDF"]);
  });

  it("cuts the excerpt to one short line of plain text without splitting a character", async () => {
    latest = [question("long", `<b>bold</b>\n\n**x**  ${"😀".repeat(100)}`)];
    await press("Read job conversation");
    await replyTo("bold");
    expect(targetText()).toBe(`Replying to: “<b>bold</b> **x** ${"😀".repeat(61)}…”`);
    expect(target()!.querySelector("b")).toBeNull();
  });

  it("says in the excerpt where the question holds hidden characters", async () => {
    latest = [question("q-hidden", "Send it\u{202E} to me?")];
    await press("Read job conversation");
    await replyTo("Send it");
    expect(targetText()).toBe("Replying to: “Send it[1 hidden character] to me?”");
    expect(sent).toEqual([]);
  });

  it("cancels with a native button, keeps the draft and returns focus to the message box", async () => {
    await replyTo("in CSV");
    await type("Draft answer");
    const cancel = buttonNamed(dom, "Cancel reply")!;
    expect(cancel.localName).toBe("button");
    expect(cancel.getAttribute("type")).toBe("button");
    cancel.focus();
    await click(cancel);
    expect(target()).toBeUndefined();
    expect(marked()).toEqual([]);
    expect(box().value).toBe("Draft answer");
    expect(box().hasAttribute("aria-describedby")).toBe(false);
    expect(dom.document.activeElement).toBe(box());
    expect(buttonNamed(dom, "Send reply")).toBeUndefined();
    expect(status()).toBe("");
    expect(sent).toEqual([]);
  });

  it("uses no parent for both normal actions after cancelling", async () => {
    for (const [label, kind] of [["Ask a question", "question"], ["Share progress", "progress"]] as const) {
      await replyTo("in CSV");
      await type("Draft");
      await press("Cancel reply");
      await press(label);
      expect(sentAs().at(-1)).toEqual([kind, "Draft", null]);
    }
    expect(sent).toHaveLength(2);
  });

  it("cancels and retargets without sending, then replies to the new target", async () => {
    await type("Draft answer");
    await replyTo("in CSV");
    await press("Cancel reply");
    await replyTo("in PDF");
    await replyTo("in CSV");
    await replyTo("in PDF");
    expect(sent).toEqual([]);
    expect(box().value).toBe("Draft answer");
    await press("Send reply");
    expect(sentAs()).toEqual([["reply", "Draft answer", "q-pdf"]]);
    expect(box().value).toBe("");
    expect(target()).toBeUndefined();
  });

  it("keeps the target and draft while earlier messages load", async () => {
    older = [question("q-old", "Should the report be in XLSX?")];
    await press("Read job conversation");
    await replyTo("in PDF");
    await type("Yes");
    await press("Earlier messages");
    expect(all("li")).toHaveLength(3);
    expect(targetText()).toBe("Replying to: “Should the report be in PDF?”");
    expect(marked()).toEqual(["Should the report be in PDF?"]);
    expect(box().value).toBe("Yes");
    expect(sent).toEqual([]);
    await press("Send reply");
    expect(sentAs()).toEqual([["reply", "Yes", "q-pdf"]]);
  });

  it("drops a target that disappears and does not take it back when it returns", async () => {
    older = [question("q-old", "Should the report be in XLSX?")];
    await press("Read job conversation");
    await press("Earlier messages");
    await replyTo("in XLSX");
    await type("Yes");
    // A fresh read holds the latest page only, so the earlier question is gone.
    await press("Read job conversation");
    expect(all("li")).toHaveLength(2);
    expect(target()).toBeUndefined();
    expect(buttonNamed(dom, "Send reply")).toBeUndefined();
    expect(status()).toBe(GONE);
    expect(box().value).toBe("Yes");
    await press("Earlier messages");
    expect(all("li")).toHaveLength(3);
    expect(target()).toBeUndefined();
    expect(marked()).toEqual([]);
    expect(sent).toEqual([]);
    await press("Ask a question");
    expect(sentAs()).toEqual([["question", "Yes", null]]);
    expect(status()).toBe("");
  });

  it("clears the notice when another question is chosen", async () => {
    await replyTo("in CSV");
    latest = [PDF];
    await press("Read job conversation");
    expect(status()).toBe(GONE);
    await replyTo("in PDF");
    expect(status()).toBe("");
    expect(targetText()).toBe("Replying to: “Should the report be in PDF?”");
  });

  it("shows no target for a message whose parent is not loaded", async () => {
    latest = [{ author: "ExampleBuyer111", message: { id: "r", kind: "reply", parent: "not-loaded", body: "Yes, CSV." } }];
    await press("Read job conversation");
    expect(target()).toBeUndefined();
    expect(status()).toBe("");
    await type("Thanks");
    await press("Ask a question");
    expect(sentAs()).toEqual([["question", "Thanks", null]]);
  });

  it("keeps target and draft after a failed send, and sends without a parent once cancelled", async () => {
    sendFails = true;
    await replyTo("in CSV");
    await type("Yes");
    await press("Send reply");
    expect(all('p[role="alert"]')[0]!.textContent).toBe("The message could not be sent. Retry while the job is open.");
    expect(targetText()).toBe("Replying to: “Should the report be in CSV?”");
    expect(box().value).toBe("Yes");
    await press("Send reply");
    expect(sent[1]).toEqual(sent[0]);
    await press("Cancel reply");
    expect(sent).toHaveLength(2);
    expect(box().value).toBe("Yes");
    sendFails = false;
    await press("Ask a question");
    expect(sentAs().at(-1)).toEqual(["question", "Yes", null]);
    expect(sent[2]!.id).not.toBe(sent[0]!.id);
  });

  it("does not offer to cancel a reply that is being sent", async () => {
    let release!: () => void;
    holdSend = new Promise<void>(resolve => { release = resolve; });
    await replyTo("in CSV");
    await type("Yes");
    await press("Send reply");
    expect(buttonNamed(dom, "Cancel reply")!.hasAttribute("disabled")).toBe(true);
    await act(async () => release());
    expect(target()).toBeUndefined();
    expect(status()).toBe("");
  });

  it("keeps a question chosen while another reply is being sent", async () => {
    let release!: () => void;
    holdSend = new Promise<void>(resolve => { release = resolve; });
    await replyTo("in CSV");
    await type("Yes");
    await press("Send reply");
    await replyTo("in PDF");
    await act(async () => release());
    expect(sentAs()).toEqual([["reply", "Yes", "q-csv"]]);
    expect(targetText()).toBe("Replying to: “Should the report be in PDF?”");
    expect(box().value).toBe("");
  });

  it("still acknowledges the message itself after a reply was cancelled", async () => {
    await replyTo("in CSV");
    await press("Cancel reply");
    await click(within(row("in PDF"), "Acknowledge"));
    expect(sentAs()).toEqual([["ack", "Acknowledged", "q-pdf"]]);
  });
});
