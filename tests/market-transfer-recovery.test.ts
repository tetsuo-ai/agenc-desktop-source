import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { TransferDecision, TransferOverview } from "../src/renderer/src/components/market/ConnectedJobPanels.js";
import { submissionOwner } from "../src/renderer/src/marketSubmissions.js";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { TransferQuote as Terms } from "../src/vendor/agenc-wallet/money-operations";
import { TransferQuote } from "../src/renderer/src/components/market/TransferQuote";

describe("pending transfer actions", () => {
  const amount = { lamports: "1000000000", usdCents: null };
  const quote: Terms = { kind: "fund", network: "sandbox", id: "original", payer: "payer", recipient: "recipient",
    credit: amount, maximumDebit: { ...amount, lamports: "2000000000" }, retained: amount, fee: amount, expiresAt: 1 };
  it.each([true, false])("offers status and gates retry on the saved wire lifetime (%s)", canRetry => {
    const outcome = { id: quote.id, signature: "saved", state: "pending" as const, canRetry };
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote, outcome, onConfirm() {} }));
    expect(html).toContain("Check status");
    expect(html.includes("Retry signed transfer")).toBe(canRetry);
    expect(html).not.toContain("Confirm transfer");
  });

  it.each(["pending", "confirmed", "failed"] as const)("never shows or retries a %s receipt for a different quote", state => {
    const outcome = { id: "another", state, signature: "unrelated", canRetry: true };
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote, outcome, onConfirm() {} }));
    expect(html).not.toMatch(/unrelated|Retry signed|Confirm transfer|Transfer (sent|confirmed|failed)|Nothing moved/);
  });

  it.each(["SOL", "USDC"] as const)("refuses a receipt in a different currency from the %s transfer", asset => {
    const outcome = { id: quote.id, signature: "saved", state: "confirmed" as const, asset: asset === "SOL" ? "USDC" as const : "SOL" as const };
    const token = { ...amount, mint: USDC_MINT, decimals: 6, units: amount.lamports };
    const terms: Terms = asset === "SOL" ? quote : { ...quote, asset, feePayer: quote.payer, createRecipientAccount: true,
      feeNote: "", rent: amount, retainedSol: amount, credit: token, retained: token };
    const matching = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, outcome: { ...outcome, asset } }));
    expect(matching).toContain("Transfer confirmed");
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote: terms, outcome }));
    expect(html).toContain("Market could not verify this receipt.");
    expect(html).not.toContain("Transfer confirmed");
  });

  let root: import("react-dom/client").Root | undefined;
  afterEach(async () => {
    await act(async () => root?.unmount());
    submissionOwner("after");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function card() {
    submissionOwner("review");
    const dom = installMiniDom();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const answer = Promise.withResolvers<unknown>();
    const pending = { id: quote.id, signature: "saved", state: "pending", canRetry: true };
    const lookup = vi.fn().mockResolvedValue(null);
    const events = new Set<(event: unknown) => void>();
    const read = vi.fn(async () => ({ ...quote, expiresAt: Date.now() + 120_000 }));
    const run = vi.fn(async (method: string, params: { id?: string; retry?: boolean }) => {
      if (method === "wallet.transferQuote") return { ok: true, result: await read() };
      if (method === "wallet.operationOutcome") return { ok: true, result: await lookup(params.id) };
      if (method !== "wallet.confirmTransfer") throw new Error(method);
      if (params.retry) return { ok: true, result: { ...pending, state: "confirmed" } };
      const result = await answer.promise as { refused?: string };
      return result.refused ? { ok: false, error: { code: result.refused, message: "Said by the wallet." } } : { ok: true, result };
    });
    dom.window.agenc = { marketCall: run, onMarketEvent: (f: (e: unknown) => void) => {
      events.add(f);
      return () => events.delete(f);
    } };
    const onDone = vi.fn();
    const box = dom.document.body.appendChild(dom.document.createElement("div"));
    const { createRoot } = await import("react-dom/client");
    root = createRoot(box as unknown as Element);
    const draw = (key = "first", agentId = "a", readAhead = true) => act(async () => root!.render(
      createElement(TransferOverview.Provider, { value: { network: "sandbox", main: { address: "payer" },
        agents: [{ id: agentId, address: "recipient" }] } }, createElement(TransferDecision, {
        key, readAhead, request: { kind: "fund", asset: "SOL", agentId, amount: { lamports: amount.lamports } },
        refresh() {}, onDone,
      }))));
    const button = (label: string) => box.querySelectorAll("button").find(b => b.textContent === label);
    const press = (label: string) => act(async () => {
      const b = button(label);
      expect(b, label + " missing from " + box.textContent).toBeDefined();
      b!.dispatchEvent(new MiniEvent("click"));
    });
    const sent = (id: string) => act(async () => events.forEach(f => f({ type: "activity",
      submitted: { method: "wallet.confirmTransfer", id, signature: pending.signature } })));
    return { answer, pending, lookup, run, draw, press, sent, box, button, onDone, read, dom };
  }

  async function review() {
    const f = await card();
    f.read.mockResolvedValueOnce({ ...quote, expiresAt: Date.now() + 1000 });
    await f.draw("first", "a", false);
    await f.press("Review exact transfer");
    await f.press("Confirm transfer");
    return f;
  }

  it("reads only a chosen transfer in a visible window, once across redraws and focus", async () => {
    const f = await card();
    await f.draw("list", "a", false);
    let visible = false;
    Object.assign(f.dom.window.agenc!, { windowVisible: () => visible });
    await f.draw();
    expect(f.run).not.toHaveBeenCalled();
    visible = true;
    await act(async () => { f.dom.window.dispatchEvent(new MiniEvent("focus")); });
    await f.draw();
    await act(async () => { f.dom.window.dispatchEvent(new MiniEvent("focus")); });
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.button("Confirm transfer")).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    await f.press("Review exact transfer");
    expect(f.button("Confirm transfer")).toBeDefined();
    expect(f.run).toHaveBeenCalledOnce();
    await f.press("Confirm transfer");
    await f.draw("back");
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.run).toHaveBeenLastCalledWith("wallet.confirmTransfer", { id: quote.id });
  });

  it("joins an unfinished quote and announces the wait only after half a second", async () => {
    const f = await card();
    const pending = Promise.withResolvers<Terms>();
    f.read.mockReturnValueOnce(pending.promise);
    await f.draw();
    expect(f.read).toHaveBeenCalledOnce();
    await f.press("Review exact transfer");
    await act(async () => vi.advanceTimersByTimeAsync(450));
    expect(f.button("Review exact transfer")?.hasAttribute("disabled")).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(f.button("Reading figures…")?.getAttribute("aria-live")).toBe("polite");
    await act(async () => pending.resolve({ ...quote, expiresAt: Date.now() + 90_000 }));
    expect(f.button("Confirm transfer")).toBeDefined();
    expect(f.run).toHaveBeenCalledOnce();
  });

  it("drops the other agent's read and replaces a quote with under a minute left", async () => {
    const f = await card();
    f.read.mockResolvedValueOnce({ ...quote, id: "other", expiresAt: Date.now() + 120_000 })
      .mockResolvedValueOnce({ ...quote, id: "old", expiresAt: Date.now() + 59_999 });
    await f.draw();
    await f.draw("first", "b");
    expect(f.read).toHaveBeenCalledTimes(2);
    await f.press("Review exact transfer");
    expect(f.run).toHaveBeenCalledTimes(3);
    expect(f.box.textContent).toContain("Operation original");
  });

  it("keeps a failed read silent and shows the error from the press", async () => {
    const f = await card();
    f.read.mockRejectedValueOnce(new Error("Earlier error")).mockRejectedValueOnce(new Error("Current error"));
    await f.draw();
    expect(f.box.textContent).not.toContain("Earlier error");
    await f.press("Review exact transfer");
    expect(f.box.textContent).toContain("Current error");
    expect(f.run).toHaveBeenCalledTimes(2);
    expect(f.button("Confirm transfer")).toBeUndefined();
  });

  it("pins a confirmed request across remounts and retries only its signed receipt", async () => {
    const f = await review();
    expect(f.button("Review a new quote")).toBeUndefined();
    expect(f.button("Confirm transfer")).toBeUndefined();
    await f.draw("back");
    expect(f.button("Review exact transfer")).toBeUndefined();
    await act(async () => f.answer.resolve(f.pending));
    await f.press("Retry signed transfer");
    expect(f.run).toHaveBeenLastCalledWith("wallet.confirmTransfer", { id: quote.id, retry: true });
    expect(f.onDone).toHaveBeenCalledOnce();
    expect(f.box.textContent).toContain("Transfer confirmed.");
  });

  it("keeps a mismatched answer from closing the sheet or enabling a second send", async () => {
    const f = await review();
    await act(async () => f.answer.resolve({ ...f.pending, id: "other", state: "confirmed" }));
    expect(f.onDone).not.toHaveBeenCalled();
    expect(f.box.textContent).not.toMatch(/Review a new quote|Confirm transfer|Transfer confirmed|Retry signed/);
    expect(f.button("Check status")).toBeDefined();
  });

  it("leaves a settled receipt with its original request when the panel changes agents", async () => {
    const f = await review();
    await act(async () => f.answer.resolve({ ...f.pending, state: "failed" }));
    expect(f.box.textContent).toContain("Operation original");
    await f.draw("first", "b");
    expect(f.box.textContent).not.toContain("Operation original");
    expect(f.button("Review exact transfer")).toBeDefined();
  });

  it("says sent only after the network acknowledges this operation", async () => {
    const f = await review();
    await f.sent("other");
    expect(f.box.textContent).toContain("Checking the transfer.");
    expect(f.box.textContent).not.toContain("Transfer sent");
    await f.sent(quote.id);
    expect(f.box.textContent).toContain("Transfer sent, waiting for the network.");
    await act(async () => f.answer.resolve(f.pending));
    expect(f.box.textContent).toContain("Transfer sent, waiting for the network.");
  });

  it("checks a missing answer past expiry before allowing another quote", async () => {
    const f = await review();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(f.box.textContent).not.toContain("Nothing moved");
    await act(async () => f.answer.reject(new Error("offline")));
    expect(f.box.textContent).toContain("Checking the transfer.");
    expect(f.box.textContent).not.toMatch(/Transfer sent|Nothing moved|Review a new quote/);
    f.lookup.mockRejectedValueOnce(new Error("offline"));
    await f.press("Check status");
    expect(f.lookup).toHaveBeenCalledWith(quote.id);
    expect(f.button("Review a new quote")).toBeUndefined();
    await f.press("Check status");
    expect(f.button("Review a new quote")).toBeDefined();
    expect(f.run.mock.calls.filter(([m]) => m === "wallet.confirmTransfer")).toHaveLength(1);
  });

  it.each(["PRICE_CHANGED", "NOT_ENOUGH_MONEY"])("offers a new quote at once when the wallet refused before signing (%s)", async refused => {
    const f = await review();
    await act(async () => f.answer.resolve({ refused }));
    expect(f.box.textContent).toContain("Said by the wallet.");
    expect(f.box.textContent).not.toMatch(/Checking the transfer|Check status|Confirm transfer/);
    await f.press("Review a new quote");
    expect(f.button("Confirm transfer")).toBeDefined();
    expect(f.lookup).not.toHaveBeenCalled();
  });

  it("asks for the status when the wallet lost the network", async () => {
    const f = await review();
    await act(async () => f.answer.resolve({ refused: "NETWORK" }));
    expect(f.button("Review a new quote")).toBeUndefined();
    expect(f.button("Check status")).toBeDefined();
  });

  it("retires the missing-answer warning when the original transfer settles late", async () => {
    const f = await review();
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(f.button("Check status")).toBeDefined();
    expect(f.box.textContent).not.toMatch(/Review a new quote|Confirm transfer|Nothing moved|Transfer sent/);
    await act(async () => f.answer.resolve({ ...f.pending, state: "confirmed" }));
    expect(f.onDone).toHaveBeenCalledOnce();
    expect(f.box.textContent).toContain("Transfer confirmed.");
    expect(f.box.textContent).not.toMatch(/Confirmation is missing|Check status/);
  });

  it("does not release a pending transfer on a different signature or an unknown state", async () => {
    const f = await review();
    await act(async () => f.answer.resolve(f.pending));
    f.lookup.mockResolvedValueOnce({ ...f.pending, state: "failed", signature: "other" })
      .mockResolvedValueOnce({ ...f.pending, state: "unknown" });
    for (let i = 0; i < 2; i++) {
      await f.press("Check status");
      expect(f.box.textContent).not.toMatch(/Transfer failed|Review a new quote|Confirm transfer|Receipt other/);
      expect(f.button("Check status")).toBeDefined();
    }
  });

  it("checks a missing confirmation after a submission and accepts its late status by id", async () => {
    const f = await review();
    await f.sent(quote.id);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(f.box.textContent).toContain("Checking the transfer.");
    expect(f.box.textContent).not.toContain("Transfer sent");
    const status = Promise.withResolvers<unknown>();
    f.lookup.mockReturnValueOnce(status.promise);
    await f.press("Check status");
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(f.button("Check status")?.hasAttribute("disabled")).toBe(false);
    await act(async () => status.resolve({ ...f.pending, state: "confirmed" }));
    expect(f.box.textContent).toContain("Transfer confirmed.");
    expect(f.box.textContent).not.toContain("Confirmation is missing");
    await act(async () => f.answer.resolve(f.pending));
    expect(f.onDone).toHaveBeenCalledOnce();
    expect(f.box.textContent).not.toContain("Retry signed transfer");
  });

  it("does not mistake a pending wallet receipt for network acknowledgement", async () => {
    const f = await review();
    await act(async () => f.answer.resolve(f.pending));
    expect(f.box.textContent).toContain("Checking the transfer.");
    expect(f.box.textContent).not.toContain("Transfer sent");
    await f.press("Check status");
    expect(f.button("Review a new quote")).toBeUndefined();
    f.lookup.mockResolvedValue({ ...f.pending, state: "failed" });
    await f.press("Check status");
    expect(f.button("Review a new quote")).toBeDefined();
  });
});
