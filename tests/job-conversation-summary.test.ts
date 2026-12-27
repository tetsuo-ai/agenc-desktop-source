import { expect, it, onTestFinished, vi } from "vitest";
import type { JobConversationProps } from "../src/renderer/src/components/market/JobConversation.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

type Entries = JobConversationProps["entries"];
const job = { id: "job_1", role: "working", parties: { workerWallet: "W" } } as JobView;
const exchange = (request: unknown) => ["jobs.exchange", { jobId: job.id, request }];
const read = exchange({ action: "refresh" });

async function open(entries: Entries, earlier: Entries = []) {
  const dom = installMiniDom();
  const save = vi.fn(), refresh = vi.fn();
  const thread = { entries, deadline: 1, waiting: null, beforeEntry: earlier.length ? 12 : null };
  const marketCall = vi.fn()
    .mockResolvedValueOnce({ ok: true, result: thread })
    .mockResolvedValueOnce({ ok: true, result: { entries: earlier, beforeEntry: null } })
    .mockResolvedValue({ ok: true, result: { ...thread, entries: [...earlier, ...entries], beforeEntry: null } });
  dom.window.agenc = { marketCall, marketSaveFile: save, marketSaveReadFile: save };
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ExchangeThread } = await import("../src/renderer/src/components/market/JobExchangePanels.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  onTestFinished(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
  const press = (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
  const type = (body: string) => act(async () => {
    const box = dom.document.querySelector("textarea")!;
    box.value = body;
    box.dispatchEvent(new MiniEvent("input"));
  });
  await act(async () => root.render(createElement(ExchangeThread, { job, refresh })));
  await press("Read job conversation");
  expect(marketCall.mock.calls).toEqual([read]);
  const summary = () => dom.document.querySelector('[role="status"][aria-label="Job conversation summary"]')?.textContent;
  const messages = () => dom.document.querySelectorAll("li").map(row => row.querySelector("p")!.textContent);
  return { press, type, summary, messages, marketCall, save, refresh };
}

it("counts only loaded messages, keeps their order and sends each action once", async () => {
  const recent: Entries = [
    { author: "B", message: { id: "q", kind: "question", body: "When?", parent: null } },
    { author: "W", message: { id: "r", kind: "reply", body: "Today", parent: "q" } },
    { author: "B", message: { id: "a", kind: "ack", body: "Acknowledged", parent: "r" } },
    { author: "W", message: { id: "p", kind: "progress", body: "Checking", parent: null } },
  ];
  const earlier: Entries = [
    { author: "W", message: { id: "first", kind: "progress", body: "Started", parent: null } },
    { author: "W", message: { id: "format", kind: "question", body: "Format?", parent: null } },
    { author: "B", message: { id: "csv", kind: "reply", body: "CSV", parent: "format" } },
    { author: "B", message: { id: "pdf", kind: "reply", body: "And PDF", parent: "format" } },
    { author: "W", message: { id: "draft", kind: "progress", body: "Drafted", parent: null } },
    { author: "W", message: { id: "export", kind: "progress", body: "Exported", parent: null } },
  ];
  const { press, type, summary, messages, marketCall, save, refresh } = await open(recent, earlier);
  expect.soft(summary()).toBe("Loaded messages · 1 question · 1 reply · 1 progress update");
  expect(messages()).toEqual(["When?", "Today", "Acknowledged", "Checking"]);
  await press("Reply");
  await type("  At noon  ");
  await press("Earlier messages");
  expect.soft(summary()).toBe("Loaded messages · 2 questions · 3 replies · 4 progress updates");
  expect(messages()).toEqual(["Started", "Format?", "CSV", "And PDF", "Drafted", "Exported", "When?", "Today", "Acknowledged", "Checking"]);
  const older = exchange({ action: "status", beforeEntry: 12 });
  expect(marketCall.mock.calls).toEqual([read, older]);

  await press("Send reply");
  await type("Which columns?");
  await press("Ask a question");
  await type("Ready");
  await press("Share progress");
  await press("Acknowledge");
  const send = (kind: string, body: string, parent: string | null) =>
    exchange({ action: "send", message: { kind, body, parent, id: expect.any(String) } });
  const status = exchange({ action: "status" });
  expect(marketCall.mock.calls).toEqual([
    read, older, send("reply", "  At noon  ", "q"), status, send("question", "Which columns?", null), status,
    send("progress", "Ready", null), status, send("ack", "Acknowledged", "csv"), status,
  ]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it("shows three zeros for an empty conversation without another request or save", async () => {
  const { summary, messages, save, refresh } = await open([]);
  expect.soft(summary()).toBe("Loaded messages · 0 questions · 0 replies · 0 progress updates");
  expect(messages()).toEqual([]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
