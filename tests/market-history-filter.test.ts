import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const row = (account: string, signature: string, delta: string, jobId: string): HistoryRow => ({
  account, signature, delta, kind: "transfer", jobId, at: null, payerFee: "0", externalSender: null, failed: false,
});

it("filters the displayed history locally and keeps both sides of a transfer and its receipt", async ({ onTestFinished }) => {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { MoneyHistory } = await import("../src/renderer/src/components/market/MoneyHistory.js");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const rows = [row("Blue", "PairTicket", "-1000", "SendJob"), row("Gold", "PairTicket", "1000", "GetJob"),
    { ...row("Other", "DepositTicket", "2500", "ShopJob"), kind: "deposit" as const, externalSender: "Visitor" }];
  const next = { account: "Other", signature: "DepositTicket" };
  const amount = { lamports: "8000", usdCents: null };
  const older: HistoryRow = { ...row("First", "OldTicket", "8", "Past"), kind: "settlement",
    usdcCredits: [{ task: "SavedCredit", kind: "credited", amount }],
    usdcMovements: [{ task: "PaidTask", recipient: "Recipient", kind: "reward", amount, signature: "OldTicket", deferred: false }] };
  const marketCall = vi.fn(async () => ({ ok: true, result: { query: {}, next: null, gaps: [], rows: [older] } }));
  dom.window.agenc = { marketCall };
  const onReceipt = vi.fn();
  await act(async () => root.render(createElement(MoneyHistory, {
    rows, gaps: [], next, query: { limit: 3 }, onReceipt, amount: lamports => ({ lamports, usdCents: null }),
  })));

  const search = (value: string) => act(() => {
    const input = box.querySelector("input")!;
    input.value = value;
    input.dispatchEvent(new MiniEvent("input"));
  });
  const click = (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
  const entries = () => box.querySelectorAll("li").map(item => item.textContent);
  const original = entries();
  expect(original).toHaveLength(2);
  for (const term of ["blu", " gOLD ", "sendj", "GETjob", "airTick"]) {
    search(term);
    expect(entries()).toEqual([original[0]]);
    expect(box.textContent).toContain("1 of 2");
  }
  await click("Receipt PairTicket");
  expect(onReceipt.mock.calls).toEqual([["PairTicket"]]);
  search("SITor");
  expect(entries()).toEqual([original[1]]);
  search("no-match");
  expect(box.textContent).toContain("No matching transactions");
  expect(entries()).toEqual([]);
  expect(marketCall).not.toHaveBeenCalled();

  await click("Older transactions");
  expect(marketCall.mock.calls).toEqual([["wallet.moneyHistory", { limit: 3, before: next }]]);
  expect(box.textContent).toContain("0 of 1");
  for (const term of ["credit", "paidt", "recip"]) {
    search(term);
    expect(entries()).toHaveLength(1);
    expect(box.textContent).toContain("OldTicket");
  }
  search("no-match");
  await click("Latest transactions");
  expect(box.textContent).toContain("0 of 2");
  await click("Clear");
  expect(entries()).toEqual(original);
  expect(box.querySelector("input")!.value).toBe("");
  expect(marketCall).toHaveBeenCalledTimes(1);
});
