import { act, createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const dateLimit = 8_640_000_000_000_000;

async function refreshBalance(checkedAt?: number | null) {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { ProviderSpendPanel } = await import("../src/renderer/src/components/ProviderSpendPanel.js");
  const providerBalance = vi.fn(async (providerId: string) => ({
    providerId, status: "available",
    balances: [{ currency: "USD", available: 4 }, { currency: "CNY", available: 27.1234 }],
    ...(checkedAt === undefined ? {} : { checkedAt }),
  }));
  const openExternal = vi.fn(), onWarningChange = vi.fn(), submit = vi.fn();
  dom.window.agenc = { providerBalance, openExternal };
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  container.addEventListener("submit", submit);
  const root = createRoot(container as unknown as Element);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(createElement(ProviderSpendPanel, {
    providerId: "deepseek", credentialRevision: "1", onWarningChange,
  })));
  expect(providerBalance).not.toHaveBeenCalled();
  await act(async () => { buttonNamed(dom, "Refresh balance")!.dispatchEvent(new MiniEvent("click")); });
  expect(providerBalance.mock.calls).toEqual([["deepseek"]]);
  expect(openExternal).not.toHaveBeenCalled();
  expect(onWarningChange).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();

  const amounts = container.querySelector(".provider-balance-amounts")!;
  expect(amounts.querySelectorAll("strong").map(node => node.textContent)).toEqual([
    `USD ${(4).toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
    `CNY ${(27.1234).toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
  ]);
  return container.querySelector(".provider-balance-meta")!;
}

it.each([undefined, null, NaN, Infinity, -dateLimit - 1, dateLimit + 1])(
  "keeps the amounts and omits the entire Checked time for %s", async checkedAt => {
    const meta = await refreshBalance(checkedAt);
    expect(meta.querySelector("time")).toBeNull();
    expect(meta.textContent).toBe("Open billing");
  },
);

it.each([-dateLimit, 0, 1_766_400_000_123, dateLimit])(
  "keeps the amounts and formats Checked for %s milliseconds", async checkedAt => {
    const meta = await refreshBalance(checkedAt);
    const time = meta.querySelector("time")!;
    const date = new Date(checkedAt);
    const label = `Checked ${date.toLocaleString()}`;
    expect(time.textContent).toBe(label);
    expect(time.getAttribute("title")).toBe(label);
    expect(time.getAttribute("datetime")).toBe(date.toISOString());
  },
);
