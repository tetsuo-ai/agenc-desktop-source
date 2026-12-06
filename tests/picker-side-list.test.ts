/**
 * Where the chat picker's side list goes (switch on): beside its row at the
 * menu's edge, its checked item level with the row, on the menu's other side
 * only when there is no room, and shifted only as far as the window needs.
 */
import { describe, expect, it } from "vitest";

import { placeSideList, SIDE_LIST_GAP, SIDE_LIST_MARGIN } from "../src/renderer/src/components/pickerSideList.js";

const viewport = { width: 1440, height: 900 };
const menu = { left: 1000, right: 1220 };

describe("picker side list placement", () => {
  it("opens left of the menu, a small gap from its edge, the checked item level with the row", () => {
    const place = placeSideList({ row: { top: 700, height: 28 }, menu, list: { width: 168, height: 190 }, anchor: 95, viewport });
    expect(place.side).toBe("left");
    expect(place.left + 168).toBe(menu.left - SIDE_LIST_GAP);
    expect(place.top + 95).toBe(714);
  });

  it("takes the menu's right only when its left has no room", () => {
    const place = placeSideList({ row: { top: 300, height: 28 }, menu: { left: 60, right: 280 }, list: { width: 168, height: 190 }, anchor: 20, viewport });
    expect(place.side).toBe("right");
    expect(place.left).toBe(280 + SIDE_LIST_GAP);
  });

  it("shifts up only as far as the window's bottom needs", () => {
    const place = placeSideList({ row: { top: 820, height: 28 }, menu, list: { width: 168, height: 300 }, anchor: 20, viewport });
    expect(place.top).toBe(viewport.height - SIDE_LIST_MARGIN - 300);
  });

  it("shifts down only as far as the window's top needs", () => {
    const place = placeSideList({ row: { top: 10, height: 28 }, menu, list: { width: 168, height: 300 }, anchor: 250, viewport });
    expect(place.top).toBe(SIDE_LIST_MARGIN);
  });

  it("keeps a list neither side can hold whole inside the window, on the roomier side", () => {
    const narrow = { width: 500, height: 900 };
    const place = placeSideList({ row: { top: 300, height: 28 }, menu: { left: 150, right: 370 }, list: { width: 300, height: 190 }, anchor: 20, viewport: narrow });
    expect(place.side).toBe("left");
    expect(place.left).toBe(SIDE_LIST_MARGIN);
    expect(place.left + 300).toBeLessThanOrEqual(narrow.width - SIDE_LIST_MARGIN);
  });
});
