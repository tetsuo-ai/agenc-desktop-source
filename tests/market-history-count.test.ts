// The money history says how many entries the page shows. A transfer between the person's own
// balances comes as two rows and shows as one entry, so it counts once.
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";

const amount = (lamports: string) => ({ lamports, usdCents: null });
const row = (signature: string, extra: Partial<HistoryRow> = {}): HistoryRow => ({
  signature, account: "A1", delta: "100", payerFee: "0", failed: false, at: 1, externalSender: null, kind: "deposit", ...extra,
} as HistoryRow);
const pair = (signature: string) => [
  row(signature, { kind: "transfer", delta: "-100" }), row(signature, { kind: "transfer", account: "A2" }),
];

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

it.each<[string, HistoryRow[], string]>([
  ["none", [], "0 entries on this page"],
  ["one", [row("s1")], "1 entry on this page"],
  ["several", [row("s1"), row("s2"), row("s3")], "3 entries on this page"],
  ["a paired transfer alone", pair("t1"), "1 entry on this page"],
  ["a paired transfer among others", [row("s1"), ...pair("t1"), row("s2")], "3 entries on this page"],
])("counts the entries shown: %s", (_name, rows, words) => {
  const html = renderToStaticMarkup(createElement(MoneyHistory, { rows, gaps: [], amount, onReceipt: () => {} }));
  expect(html).toContain(`role="status">${words}</p>`);
  expect(html.split("<li>").length - 1).toBe(Number.parseInt(words, 10));
});

it("follows Older and Latest in the same status element", async () => {
  const dom = installMiniDom();
  const older = { rows: [...pair("t1"), row("s4")], gaps: [], next: null, query: {} };
  const marketCall = vi.fn(async () => ({ ok: true, result: older }));
  Object.assign(dom.window, { agenc: { marketCall } });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  const onReceipt = vi.fn();
  const next = { before: "s3" } as never;
  await act(async () => {
    root.render(createElement(MoneyHistory, { rows: [row("s1"), row("s2"), row("s3")], gaps: [], next, query: {}, amount, onReceipt }));
  });
  const press = (label: string) => act(async () => {
    const node = buttonNamed({ window: dom.window as never, document: dom.document as never } as never, label);
    if (node === undefined) throw new Error(`no button ${label}`);
    node.dispatchEvent(new MiniEvent("click"));
  });
  const status = container.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("3 entries on this page");

  await press("Older");
  expect(marketCall).toHaveBeenCalledWith("wallet.moneyHistory", { before: next });
  expect(status.textContent).toBe("2 entries on this page");

  await press("Latest");
  expect(status.textContent).toBe("3 entries on this page");
  expect(container.querySelector('[role="status"]')).toBe(status);
  expect(marketCall).toHaveBeenCalledTimes(1);

  // Receipts still open by the signature of the row.
  await press("Receipt s1");
  expect(onReceipt).toHaveBeenCalledExactlyOnceWith("s1");
});
