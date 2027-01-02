// A file a view read in parts and checked is saved through the app, never by a link of the page.
import { createHash } from "node:crypto";
import { act, createElement, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { SaveReadFile } from "./SaveReadFile.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";

afterEach(() => { vi.unstubAllGlobals(); });

const bytes = Buffer.from("order,total\n42,5.00\n");
const file = { name: "report.csv", type: "text/csv", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
const hash = "2".repeat(64);
const parts: Record<string, Buffer> = { text: Buffer.from("Your report"), [file.name]: bytes, [file.sha256]: bytes };
const job = { id: "job_1", agentId: "agent", role: "buying", status: "delivered", task: "Task", acceptance: [], autoApproveAt: null, result: { text: "Your report", uri: null, hash, files: [file], verified: true } } as unknown as JobView;

async function marketCall(method: string, asked: { part: string; offset: number; hash?: string }) {
  const read = (part: Buffer) => ({ totalBytes: part.length, base64: part.toString("base64") });
  if (method === "jobs.exchange") return { ok: true, result: { text: "Your report", files: [file], hash, verified: true } };
  if (method === "work.inspect") return { ok: true, result: { ...read(parts[asked.part]!), hash: asked.hash, part: asked.part, next: null, files: [file], correctionCents: 0 } };
  if (method === "jobs.readDeliveryChunk") return { ok: true, result: { ...read(parts[asked.part]!), binding: { task: "Task", deliveryHash: hash }, manifest: "m", part: asked.part, offset: asked.offset } };
  return { ok: false, error: { code: "NOT_FOUND", message: "No." } };
}

const VIEWS: readonly [string, readonly string[], () => Promise<ReactElement>][] = [
  ["a held result", ["Inspect full result", `report.csv (${bytes.length} bytes)`], async () => createElement((await import("./HeldResult.js")).HeldResult, { agentId: "agent", task: "Task", hash, refresh() {} })],
  ["a private delivery", ["Collect private delivery", "Read report.csv"], async () => createElement((await import("./JobExchangePanels.js")).CollectedDelivery, { job, refresh() {} })],
  ["an inspected delivery", ["Inspect verified delivery", "report.csv"], async () => createElement((await import("./JobExchangePanels.js")).BuyerEvidence, { job, refresh() {} })],
];

for (const [name, presses, view] of VIEWS) {
  it(`saves the checked bytes of ${name} and says where`, async () => {
    const dom = installMiniDom();
    const marketSaveReadFile = vi.fn(async () => ({ ok: true, path: "/home/you/report.csv" }));
    dom.window.agenc = { marketCall, marketSaveReadFile };
    const { createRoot } = await import("react-dom/client");
    const page = await view();
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    try {
      await act(async () => { root.render(page); });
      for (const label of [...presses, "Save verified report.csv"]) {
        await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
        await settle();
      }
      expect(dom.document.querySelectorAll("a")).toHaveLength(0);
      expect(marketSaveReadFile).toHaveBeenCalledOnce();
      const [savedName, saved] = marketSaveReadFile.mock.calls[0] as unknown as [string, Uint8Array];
      expect([savedName, Buffer.from(saved).toString()]).toEqual(["report.csv", bytes.toString()]);
      expect(dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    } finally { await act(async () => root.unmount()); }
  });
}

it("retries only the selected file, retaining the verified message and checking the bytes again", async () => {
  const dom = installMiniDom();
  const calls: string[] = [];
  let attempts = 0;
  dom.window.agenc = {
    marketCall: async (method: string, request: { part: string; offset: number }) => {
      calls.push(method + "/" + request.part);
      if (request.part === file.name && ++attempts === 1) throw new Error("Offline");
      const response = await marketCall(method, request);
      if (request.part === file.name && attempts === 2 && response.result) {
        return { ...response, result: { ...response.result, base64: Buffer.alloc(bytes.length).toString("base64") } };
      }
      return response;
    },
  };
  const { createRoot } = await import("react-dom/client");
  const { BuyerEvidence } = await import("./JobExchangePanels.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const press = async (label: string) => {
    await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
    // The file hash check finishes outside React's event handler.
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(buttonNamed(dom, file.name)?.hasAttribute("disabled")).toBe(false);
    });
  };
  try {
    await act(async () => root.render(createElement(BuyerEvidence, { job, refresh() {} })));
    await press("Inspect verified delivery");
    await press(file.name);
    expect(dom.document.body.textContent).toContain("Could not verify report.csv");
    expect(dom.document.body.textContent).not.toContain("Payment approval is pending");
    await press("Retry");
    expect(buttonNamed(dom, "Retry")?.hasAttribute("disabled")).toBe(false);
    expect(dom.document.body.textContent).toContain("Your report");
    expect(buttonNamed(dom, "Save verified report.csv")).toBeFalsy();
    await press("Retry");
    expect(buttonNamed(dom, "Save verified report.csv")).toBeTruthy();
    expect(dom.document.body.textContent).toContain("Your report");
    expect(buttonNamed(dom, "Retry")).toBeFalsy();
    expect(calls).toEqual(["text", file.name, file.name, file.name].map(part => "jobs.readDeliveryChunk/" + part));
  } finally { await act(async () => root.unmount()); }
});

it("updates only the review deadline without redrawing or reading file previews", async () => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { DeliveryManifest } = await import("./DeliveryManifest.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const previews = new Map([[file.name, "Verified preview"]]);
  const renderPreview = vi.spyOn(previews, "get");
  const onRead = vi.fn(async () => {});
  vi.useFakeTimers();
  try {
    const start = Date.now();
    await act(async () => root.render(createElement(DeliveryManifest, {
      text: "Delivery", verified: true, files: [file], previews, repairs: [],
      reviewEndsAt: start + 61_000, onRetry() {}, onRead,
    })));
    expect(dom.document.body.textContent).toContain("2 minutes remaining");
    expect(dom.document.body.textContent).toContain("Verified preview");
    renderPreview.mockClear();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(dom.document.body.textContent).toContain("1 minute remaining");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(dom.document.body.textContent).toContain("The review window has ended");
    expect(renderPreview).not.toHaveBeenCalled();
    expect(onRead).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

type SaveResult = Awaited<ReturnType<typeof window.agenc.marketSaveReadFile>>;
type SaveCall = (name: string, bytes: Uint8Array) => Promise<SaveResult>;

function pendingSave() {
  let resolve!: (value: SaveResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<SaveResult>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function mountSaveReadFile(marketSaveReadFile: SaveCall) {
  const dom = installMiniDom();
  dom.window.agenc = { marketSaveReadFile };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const render = (bytes: Uint8Array, name = "report.csv") =>
    act(async () => root.render(createElement(SaveReadFile, { file: { name, bytes } })));
  const button = () => dom.document.querySelector("button")!;
  const press = () => act(async () => { button().dispatchEvent(new MiniEvent("click")); });
  const status = () => dom.document.querySelector('[role="status"]')!.textContent.trim();
  return { render, button, press, status, close: () => act(async () => root.unmount()) };
}

it.each(["success", "failure", "rejection"])("ignores late %s after replacement with the same name and length", async outcome => {
  const first = pendingSave();
  const second = pendingSave();
  const save = vi.fn<SaveCall>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const page = await mountSaveReadFile(save);
  try {
    await page.render(Buffer.from("first"));
    await page.press();
    const next = Buffer.from("other");
    await page.render(next);
    await page.press();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("report.csv", next);
    const finishOld = () => act(async () => {
      if (outcome === "rejection") first.reject(new Error("Offline"));
      else if (outcome === "failure") first.resolve({ ok: false, cancelled: false, message: "Failed" });
      else first.resolve({ ok: true, path: "old.csv" });
    });
    if (outcome === "failure") {
      await finishOld();
      expect(page.button().hasAttribute("disabled")).toBe(true);
      expect(page.status()).toBe("");
    }
    await act(async () => { second.resolve({ ok: true, path: "new.csv" }); });
    if (outcome !== "failure") await finishOld();
    expect(page.status()).toBe("Saved to new.csv");
  } finally { await page.close(); }
});

it("clears feedback on replacement, retries failure and keeps cancellation neutral", async () => {
  const save = vi.fn<SaveCall>()
    .mockResolvedValueOnce({ ok: true, path: "first.csv" })
    .mockResolvedValueOnce({ ok: false, cancelled: false, message: "Folder full." })
    .mockRejectedValueOnce(new Error("Gone"))
    .mockResolvedValueOnce({ ok: true, path: "new.csv" })
    .mockResolvedValueOnce({ ok: false, cancelled: true });
  const page = await mountSaveReadFile(save);
  try {
    await page.render(Buffer.from("first"));
    await page.press();
    expect(page.status()).toBe("Saved to first.csv");
    const replacement = Buffer.from("other");
    await page.render(replacement);
    expect(page.status()).toBe("");
    await page.press();
    expect(page.status()).toBe("Folder full.");
    await page.press();
    expect(page.status()).toBe("The file could not be saved there.");
    await page.press();
    expect(page.status()).toBe("Saved to new.csv");
    await page.press();
    expect(page.status()).toBe("Saved to new.csv");
    await page.render(replacement, "renamed.csv");
    expect(page.status()).toBe("");
  } finally { await page.close(); }
});

it("prevents duplicate saves even before the busy button redraws", async () => {
  const pending = pendingSave();
  const save = vi.fn<SaveCall>().mockReturnValue(pending.promise);
  const page = await mountSaveReadFile(save);
  try {
    await page.render(bytes);
    await act(async () => {
      page.button().dispatchEvent(new MiniEvent("click"));
      page.button().dispatchEvent(new MiniEvent("click"));
    });
    expect(save).toHaveBeenCalledTimes(1);
    await page.render(bytes);
    expect(page.button().hasAttribute("disabled")).toBe(true);
    await act(async () => { pending.resolve({ ok: false, cancelled: true }); });
    await page.press();
    expect(save).toHaveBeenCalledTimes(2);
  } finally { await page.close(); }
});
