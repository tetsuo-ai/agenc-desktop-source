import { describe, expect, it } from "vitest";
import { boxesOverlap, FLOATING_OVERLAYS, overlayCoversPage } from "../src/renderer/src/nativeOverlayGuard.js";

const page = { left: 940, top: 85, right: 1430, bottom: 890 };
const el = (left: number, top: number, width: number, height: number) => ({
  getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
});
const root = (elements: readonly object[], seen?: string[]) => ({
  querySelectorAll: (selector: string) => { seen?.push(selector); return elements; },
}) as unknown as ParentNode;

describe("cards over the native browser page", () => {
  it("covers the page when a card reaches into it, as the Market card at the top right does", () => {
    expect(overlayCoversPage(root([el(1086, 53, 336, 632)]), page, null)).toBe(true);
  });

  it("leaves the page alone for a card that stays in the chat column or only touches the edge", () => {
    expect(overlayCoversPage(root([el(380, 600, 530, 180)]), page, null)).toBe(false);
    expect(overlayCoversPage(root([el(700, 600, 240, 180)]), page, null)).toBe(false);
    expect(boxesOverlap({ left: 0, top: 0, right: 940, bottom: 10 }, page)).toBe(false);
  });

  it("ignores hidden overlays, the pane's own parts and a panel with no size", () => {
    expect(overlayCoversPage(root([el(1000, 100, 0, 200)]), page, null)).toBe(false);
    const own = el(1000, 100, 200, 200);
    const owner = { contains: (node: unknown) => node === own } as unknown as Element;
    expect(overlayCoversPage(root([own]), page, owner)).toBe(false);
    expect(overlayCoversPage(root([el(1000, 100, 200, 200)]), { left: 0, top: 0, right: 0, bottom: 0 }, null)).toBe(false);
  });

  it("looks for approval cards, permission prompts, dialogs and menus", () => {
    const seen: string[] = [];
    overlayCoversPage(root([], seen), page, null);
    expect(seen).toEqual([FLOATING_OVERLAYS]);
    for (const selector of [".market-toast", ".perm-sheet", "dialog[open]", "[role=\"dialog\"]", "[role=\"menu\"]", ".select-menu", "[data-over-native]"]) {
      expect(FLOATING_OVERLAYS).toContain(selector);
    }
  });
});
