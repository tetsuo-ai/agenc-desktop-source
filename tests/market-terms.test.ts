// Our Terms stand above the first button that hires, posts, offers, takes work or pays. That press is the yes.
import { readdirSync, readFileSync } from "node:fs";
import { act, createElement } from "react";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { DecisionButtons } from "../src/renderer/src/components/market/Terms.js";

const LINE = "By hiring you agree to the Terms and confirm that you are 18 or older.";
let dom: ReturnType<typeof installMiniDom>;
let kept: Map<string, string>;
const openExternal = vi.fn(async () => {});
let root: import("react-dom/client").Root | undefined;

beforeEach(() => {
  dom = installMiniDom();
  kept = new Map();
  openExternal.mockClear();
  Object.assign(dom.window, {
    agenc: { openExternal },
    localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } },
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

/** A fresh card with the two buttons of every decision. */
async function card(by: string | null = "hiring", onYes = vi.fn()) {
  await act(async () => root?.unmount());
  const { createRoot } = await import("react-dom/client");
  root = createRoot(dom.document.body as unknown as Element);
  const draw = (next: string | null) => act(async () => root!.render(createElement(DecisionButtons, { by: next ?? undefined },
    createElement("button", { className: "market-button market-button-primary", onClick: onYes }, "Hire for 5.00 USDC"),
    createElement("button", { className: "market-button" }, "No thanks"))));
  await draw(by);
  return { draw, onYes };
}
const press = (name: string) => act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });
const text = () => dom.document.body.textContent;

it("stands above the button until the first yes and never again", async () => {
  const first = await card();
  expect(text()).toContain(LINE);
  const link = dom.document.querySelector("a")!;
  expect([link.textContent, link.getAttribute("href")]).toEqual(["Terms", "https://agenc.ag/terms"]);
  link.dispatchEvent(new MiniEvent("click"));
  expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://agenc.ag/terms");
  expect(kept.size).toBe(0);
  await press("Hire for 5.00 USDC");
  expect(first.onYes).toHaveBeenCalledOnce();
  // Nothing moves under the pointer after the press.
  await first.draw("hiring");
  expect(text()).toContain(LINE);
  await card();
  expect(text()).not.toContain("Terms");
  await card("posting");
  expect(text()).not.toContain("Terms");
});

it("takes no other button for a yes", async () => {
  await card();
  await press("No thanks");
  await card();
  expect(text()).toContain(LINE);
  // A main button that only leads on, such as a look at the price, is no yes either.
  await card(null);
  expect(text()).not.toContain("Terms");
  await press("Hire for 5.00 USDC");
  expect(kept.size).toBe(0);
});

it("asks again when the yes could not be kept or was given to older Terms", async () => {
  kept.set("agenc-desktop:terms", "2026-01-01");
  await card();
  expect(text()).toContain(LINE);
  (dom.window as unknown as { localStorage: Storage }).localStorage.setItem = () => { throw new Error("full"); };
  const { onYes } = await card();
  await press("Hire for 5.00 USDC");
  expect(onYes).toHaveBeenCalledOnce();
  await card();
  expect(text()).toContain(LINE);
});

it("stands in every card of Market that spends money", () => {
  const folder = new URL("../src/renderer/src/components/market/", import.meta.url);
  const found: string[] = [], bare: string[] = [];
  for (const name of readdirSync(folder).filter(file => file.endsWith(".tsx") && !file.includes(".test."))) {
    const file = ts.createSourceFile(name, readFileSync(new URL(name, folder), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    (function visit(node: ts.Node): void {
      const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
      if (tag && tag.tagName.getText(file) === "button" && /market-purchase-decision|data-market-pay/.test(tag.attributes.getText(file))) {
        let parent: ts.Node | undefined = node.parent;
        while (parent && !(ts.isJsxElement(parent) && parent.openingElement.tagName.getText(file) === "DecisionButtons")) parent = parent.parent;
        (parent ? found : bare).push(name);
      }
      ts.forEachChild(node, visit);
    })(file);
  }
  expect(bare).toEqual([]);
  expect([...new Set(found)].sort()).toEqual(["ChatMarketCard.tsx", "MarketHire.tsx", "MarketJobs.tsx", "PurchaseRecovery.tsx", "ReadyToPost.tsx", "parts.tsx"]);
});
