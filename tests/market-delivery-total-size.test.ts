import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeliveryManifestProps } from "../src/renderer/src/components/market/DeliveryManifest.js";
import type { DeliveryFile } from "../src/vendor/agenc-wallet/delivery-files.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

let dom: ReturnType<typeof installMiniDom>;
let box: MiniElement;
let root: { render(node: unknown): void; unmount(): void };
const marketCall = vi.fn();
const fetched = vi.fn();
const onRead = vi.fn(async (_file: DeliveryFile) => {});

const file = (name: string, bytes: number, digit = "a"): DeliveryFile => ({ name, bytes, type: "application/pdf", sha256: digit.repeat(64) });
const n = (value: number) => value.toLocaleString();

beforeEach(async () => {
  vi.resetModules();
  dom = installMiniDom();
  vi.stubGlobal("fetch", fetched);
  dom.window.agenc = { marketCall };
  const { createRoot } = await import("react-dom/client");
  box = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(box as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function show(props: Partial<DeliveryManifestProps>) {
  const { DeliveryManifest } = await import("../src/renderer/src/components/market/DeliveryManifest.js");
  await act(async () => root.render(createElement(DeliveryManifest, {
    text: "Done.", files: [], repairs: [], verified: true, reviewEndsAt: null, onRetry() {}, onRead, ...props,
  })));
}
const totals = () => box.querySelectorAll("p").map(node => node.textContent).filter(text => text.endsWith("in total"));
const press = (name: string) => act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });

it.each([
  ["one empty file", [0], "1 file · 0 bytes in total"],
  ["one file of one byte", [1], "1 file · 1 byte in total"],
  ["one larger file", [42], "1 file · 42 bytes in total"],
  ["two files that make one byte", [0, 1], "2 files · 1 byte in total"],
  ["two empty files", [0, 0], "2 files · 0 bytes in total"],
  ["three files", [262_144, 1_000, 5], `3 files · ${n(263_149)} bytes in total`],
])("counts %s", async (_name, sizes, words) => {
  await show({ files: sizes.map((bytes, index) => file(`part-${index}.pdf`, bytes)) });
  expect(totals()).toEqual([words]);
});

it("stands above the files and keeps each size, hash and open action", async () => {
  const files = [file("report.pdf", 1_200, "a"), file("chart.pdf", 34, "b")];
  await show({ files });
  const sheet = box.querySelector("section")!;
  const tags = sheet.children.map(node => node.localName);
  expect(sheet.children[tags.indexOf("ul") - 1]!.textContent).toBe(`2 files · ${n(1_234)} bytes in total`);
  expect(box.querySelectorAll("li").map(node => node.textContent)).toEqual([
    `report.pdf${n(1_200)} bytes · application/pdf${"a".repeat(64)}`,
    `chart.pdf34 bytes · application/pdf${"b".repeat(64)}`,
  ]);
  await press("chart.pdf");
  expect(onRead.mock.calls).toEqual([[files[1]]]);
});

it("follows a revised delivery", async () => {
  await show({ files: [file("report.pdf", 900), file("chart.pdf", 100)] });
  expect(totals()).toEqual([`2 files · ${n(1_000)} bytes in total`]);
  await show({ files: [file("report.pdf", 7, "c")] });
  expect(totals()).toEqual(["1 file · 7 bytes in total"]);
  await show({ files: [] });
  expect(totals()).toEqual([]);
});

it("says no total for an unverified or text-only delivery", async () => {
  await show({ files: [file("report.pdf", 900)] });
  expect(totals()).toHaveLength(1);
  await show({ files: [file("report.pdf", 900)], verified: false });
  expect(totals()).toEqual([]);
  await show({ files: [] });
  expect(totals()).toEqual([]);
  expect(box.textContent).toContain("Done.");
});

it("keeps the verified total and retries only the file that could not be read", async () => {
  const files = [file("report.pdf", 900), file("chart.pdf", 100)];
  const onRetry = vi.fn();
  onRead.mockRejectedValueOnce(new Error("The file changed."));
  await show({ files, onRetry });
  await press("report.pdf");
  expect(box.textContent).toContain("Could not verify report.pdf");
  expect(totals()).toEqual([`2 files · ${n(1_000)} bytes in total`]);
  await press("Retry");
  expect(onRead.mock.calls).toEqual([[files[0]], [files[0]]]);
  expect(onRetry).not.toHaveBeenCalled();
  expect(buttonNamed(dom, "Retry")).toBeUndefined();
  expect(totals()).toHaveLength(1);
});

it("downloads no file to show the total", async () => {
  await show({ files: [file("report.pdf", 900), file("chart.pdf", 100)] });
  expect(totals()).toHaveLength(1);
  expect(onRead).not.toHaveBeenCalled();
  expect(marketCall).not.toHaveBeenCalled();
  expect(fetched).not.toHaveBeenCalled();
});

it("reads only the message when a delivery of large files is inspected", async () => {
  const { BuyerEvidence } = await import("../src/renderer/src/components/market/JobExchangePanels.js");
  const hash = "d".repeat(64);
  const message = Buffer.from("Two files.");
  marketCall.mockImplementation(async (_method: string, { part, offset }: { part: string; offset: number }) => ({ ok: true, result: {
    binding: { task: "Task", deliveryHash: hash }, manifest: "current", part, offset, totalBytes: message.length, base64: message.toString("base64") } }));
  const job = { id: "job_1", agentId: "agent_1", task: "Task", role: "buying", status: "delivered", autoApproveAt: null,
    result: { text: "Two files.", uri: null, hash, files: [file("report.pdf", 200_000), file("chart.pdf", 100_000)], verified: true } } as unknown as JobView;
  const refresh = vi.fn();
  await act(async () => root.render(createElement(BuyerEvidence, { job, refresh })));
  await act(async () => {
    buttonNamed(dom, "Inspect verified delivery")!.dispatchEvent(new MiniEvent("click"));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled(), { interval: 5 });
  });
  expect(totals()).toEqual([`2 files · ${n(300_000)} bytes in total`]);
  expect(marketCall.mock.calls.map(([, request]) => request.part)).toEqual(["text"]);
});
