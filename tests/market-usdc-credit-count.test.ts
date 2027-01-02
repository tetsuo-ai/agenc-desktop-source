import { afterEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const fee = { lamports: "5000", usdCents: null };
const zero = { lamports: "0", usdCents: null };
const credit = { mint: USDC_MINT, decimals: 6, units: "300000", lamports: "300000", usdCents: null };
const row = { task: "first", recipient: "fixture", credit, rentRefund: zero };

afterEach(() => { vi.unstubAllGlobals(); });

async function mount(marketCall: (method: string) => Promise<unknown>) {
  const dom = installMiniDom();
  dom.window.agenc = { marketCall };
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { UsdcCredits } = await import("../src/renderer/src/components/market/UsdcCredits.js");
  const view = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(view as unknown as Element);
  const overview = { network: "mainnet", main: { address: row.recipient }, agents: [] } as unknown as WalletOverview;
  await act(async () => { root.render(createElement(UsdcCredits, { overview, refresh: () => {} })); });
  return {
    act, view,
    heading: () => view.querySelector(".market-section-head")?.querySelector("h3")?.textContent,
    press: (label: string) => act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); }),
    end: () => act(async () => { root.unmount(); }),
  };
}

it("counts one loaded credit and omits the count during a refresh, on an incomplete reply and when empty", async () => {
  const refresh = Promise.withResolvers<unknown>();
  const wallet = vi.fn().mockResolvedValueOnce({ ok: true, result: [row] })
    .mockReturnValueOnce(refresh.promise).mockResolvedValueOnce({ ok: true, result: [] });
  const { act, view, heading, press, end } = await mount(wallet);
  try {
    expect(heading()).toBe("1 USDC credit owed to you");
    await press("Check USDC credits");
    expect(view.textContent).toContain("Checking USDC credits");
    expect(heading()).toBe("USDC owed to you");
    await act(async () => { refresh.resolve({ ok: true, result: [row, { task: "partial" }] }); });
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("Could not check USDC credits. Any credits shown may be out of date.");
    expect(heading()).toBe("USDC owed to you");
    await press("Check USDC credits");
    expect(view.querySelector('[role="status"]')?.textContent).toBe("No USDC credits are due.");
    expect(heading()).toBeUndefined();
  } finally { await end(); }
});

it("counts two credits through a pending collection and one after confirmation", async () => {
  const receipt = { id: "quote", signature: "receipt" };
  const { view, heading, press, end } = await mount(async method => {
    switch (method) {
      case "wallet.usdcCredits": return { ok: true, result: [row, { ...row, task: "second" }] };
      case "wallet.creditQuote": return { ok: true, result: { ...row, id: receipt.id, kind: "collect", asset: "USDC",
        payer: row.recipient, creator: row.recipient, network: "mainnet", fee, rent: zero, maximumDebit: fee,
        retainedSol: fee, createRecipientAccount: false, expiresAt: Date.now() + 60_000 } };
      case "wallet.confirmTransfer": return { ok: true, result: { ...receipt, state: "pending" } };
      case "wallet.operationOutcome": return { ok: true, result: { ...receipt, state: "confirmed", collected: credit } };
      default: throw new Error("Unexpected call: " + method);
    }
  });
  try {
    expect(heading()).toBe("2 USDC credits owed to you");
    await press("Collect");
    await press("Confirm collection");
    expect(view.textContent).toContain("Collection is awaiting confirmation.");
    expect(heading()).toBe("2 USDC credits owed to you");
    await press("Check status");
    expect(view.textContent).toContain("Collected 0.30 USDC");
    expect(heading()).toBe("1 USDC credit owed to you");
  } finally { await end(); }
});
