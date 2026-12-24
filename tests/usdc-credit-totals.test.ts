import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsdcCredits } from "../src/renderer/src/components/market/UsdcCredits.js";
import type { UsdcCredit } from "../src/shared/usdcCredits.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const main = "M".repeat(44), writer = "W".repeat(44), strangerA = "X".repeat(44), strangerB = "Y".repeat(44);
const overview = { network: "mainnet", main: { address: main }, agents: [{ address: writer, name: "Writer" }] } as unknown as WalletOverview;
const zero = { lamports: "0", usdCents: 0 };
const fee = { lamports: "5000", usdCents: 0.1 };
const usdc = (units: string) => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
const credit = (task: string, recipient: string, units: string): UsdcCredit =>
  ({ task: task.repeat(44), recipient, credit: usdc(units), rentRefund: zero });
const mixed = [credit("A", writer, "100001"), credit("B", main, "1500000"), credit("C", writer, "200002"),
  credit("D", strangerA, "1"), credit("E", strangerB, "1")];

let root: import("react-dom/client").Root | undefined;
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  vi.unstubAllGlobals();
});

async function mount(first: UsdcCredit[]) {
  const dom = installMiniDom();
  const wallet = { rows: first, offline: false, state: "confirmed", dropReply: false };
  let quoted: UsdcCredit | undefined;
  const receipt = () => ({ ok: true, result: { id: "q", signature: "receipt", state: wallet.state,
    collected: wallet.state === "confirmed" ? quoted!.credit : undefined } });
  const api = vi.fn(async (method: string, params: { task: string; recipient: string }) => {
    if (method === "wallet.usdcCredits") {
      return wallet.offline ? { ok: false, error: { code: "UNAVAILABLE", message: "offline" } } : { ok: true, result: wallet.rows };
    }
    if (method === "wallet.creditQuote") {
      quoted = wallet.rows.find(row => row.task === params.task && row.recipient === params.recipient)!;
      return { ok: true, result: { ...quoted, id: "q", kind: "collect", asset: "USDC", network: "mainnet", payer: main,
        creator: main, fee, rent: zero, maximumDebit: fee, retainedSol: fee, createRecipientAccount: false,
        expiresAt: Date.now() + 60_000 } };
    }
    if (method === "wallet.confirmTransfer" && wallet.dropReply) throw new Error("reply lost");
    return receipt();
  });
  dom.window.agenc = { marketCall: api };
  const { createRoot } = await import("react-dom/client");
  const view = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(view as unknown as Element);
  await act(async () => { root!.render(createElement(UsdcCredits, { overview, refresh() {} })); });
  const press = (label: string) => act(async () => {
    const button = buttonNamed(dom, label);
    expect(button, label).toBeDefined();
    button!.dispatchEvent(new MiniEvent("click"));
  });
  const totals = () => view.querySelectorAll("li").map(line => line.textContent);
  const methods = () => api.mock.calls.map(([method]) => method);
  return { view, wallet, press, totals, methods };
}

describe("totals of outstanding USDC credits by recipient", () => {
  it("counts and adds the rows of each recipient, keeping unknown recipients separate", async () => {
    const { totals, methods } = await mount(mixed);
    expect(totals()).toEqual([
      "Writer · 2 credits · 0.300003 USDC still owed",
      "Your main balance · 1 credit · 1.50 USDC still owed",
      `Unknown recipient ${strangerA} · 1 credit · 0.000001 USDC still owed`,
      `Unknown recipient ${strangerB} · 1 credit · 0.000001 USDC still owed`,
    ]);
    // The summary comes from the rows already read: no quote and no other call.
    expect(methods()).toEqual(["wallet.usdcCredits"]);
  });

  it("adds integer units exactly above the safe Number range", async () => {
    // 2^53 + 1 and two of the largest single credits: Number would round each of these.
    const largest = "18446744073709551615";
    const { totals } = await mount([credit("A", writer, "9007199254740993"), credit("B", writer, "2"),
      credit("C", main, largest), credit("D", main, largest)]);
    expect(totals()).toEqual([
      "Writer · 2 credits · 9007199254.740995 USDC still owed",
      "Your main balance · 2 credits · 36893488147419.10323 USDC still owed",
    ]);
  });

  it("shows no summary for empty rows", async () => {
    const { view, wallet, totals, press } = await mount([]);
    expect(totals()).toEqual([]);
    expect(view.querySelector("ul")).toBeNull();
    await press("Check USDC credits");
    expect(view.textContent).toContain("No USDC credits are due.");
    expect(view.querySelector("ul")).toBeNull();
    wallet.rows = [credit("A", writer, "100000")];
    await press("Check USDC credits");
    expect(totals()).toEqual(["Writer · 1 credit · 0.10 USDC still owed"]);
    wallet.rows = [];
    await press("Check USDC credits");
    expect(view.querySelector("ul")).toBeNull();
  });

  it("updates after refresh and keeps the last totals with the stale warning on failure", async () => {
    const { view, wallet, totals, press } = await mount([credit("A", writer, "100000")]);
    expect(totals()).toEqual(["Writer · 1 credit · 0.10 USDC still owed"]);
    wallet.rows = [...wallet.rows, credit("B", writer, "250000")];
    await press("Check USDC credits");
    expect(totals()).toEqual(["Writer · 2 credits · 0.35 USDC still owed"]);
    wallet.offline = true;
    await press("Check USDC credits");
    expect(view.textContent).toContain("Could not check USDC credits. Any credits shown may be out of date.");
    expect(totals()).toEqual(["Writer · 2 credits · 0.35 USDC still owed"]);
    wallet.offline = false;
    wallet.rows = [];
    await press("Check USDC credits");
    expect(view.textContent).not.toContain("may be out of date");
    expect(totals()).toEqual([]);
  });

  it("takes a confirmed collection out of the totals, and nothing before that", async () => {
    const { view, wallet, totals, press, methods } = await mount([credit("A", writer, "100000"), credit("B", writer, "250000")]);
    const both = ["Writer · 2 credits · 0.35 USDC still owed"];
    wallet.state = "failed";
    await press("Collect");
    expect(totals()).toEqual(both);
    await press("Confirm collection");
    expect(view.textContent).toContain("Collection failed");
    expect(totals()).toEqual(both);
    wallet.state = "confirmed";
    await press("Collect");
    await press("Confirm collection");
    expect(view.textContent).toContain("Collected 0.10 USDC");
    expect(totals()).toEqual(["Writer · 1 credit · 0.25 USDC still owed"]);
    expect(view.textContent).not.toMatch(/spendable|available|ready to (spend|use)/i);
    expect(methods().filter(method => method === "wallet.usdcCredits")).toHaveLength(1);
  });

  it("updates when Check status finds a collection confirmed after a lost reply", async () => {
    const { wallet, totals, press } = await mount([credit("A", main, "100000")]);
    wallet.dropReply = true;
    await press("Collect");
    await press("Confirm collection");
    expect(totals()).toEqual(["Your main balance · 1 credit · 0.10 USDC still owed"]);
    await press("Check status");
    expect(totals()).toEqual([]);
  });
});
