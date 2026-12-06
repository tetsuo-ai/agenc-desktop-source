import { describe, expect, it } from "vitest";
import { placeSelectMenu } from "./selectMenuPlacement.js";

const window = { width: 900, height: 700 };
// A trigger 30 px tall; the stylesheet lays its menu out 6 px under it, right edges aligned.
const trigger = (top: number, left = 600) => ({ left, top, width: 120, height: 30 });
const natural = (top: number, height: number, left = 560, width = 160) => ({ left, top: top + 36, width, height });

describe("where an open Select's menu goes", () => {
  it("stays where the stylesheet puts it when it fits", () => {
    expect(placeSelectMenu(trigger(100), natural(100, 120), window))
      .toEqual({ left: 560, top: 136, width: 160, maxHeight: null, up: false });
  });

  it("opens above its trigger, the same gap away, when it does not fit below and there is more room above", () => {
    expect(placeSelectMenu(trigger(640), natural(640, 120), window))
      .toEqual({ left: 560, top: 640 - 6 - 120, width: 160, maxHeight: null, up: true });
  });

  it("scrolls in the larger room when it fits on neither side", () => {
    // 60 px above the trigger, 34 below: above, as tall as the room.
    expect(placeSelectMenu(trigger(74), natural(74, 400), { width: 900, height: 160 }))
      .toEqual({ left: 560, top: 8, width: 160, maxHeight: 60, up: true });
    // More room below: it stays below and scrolls.
    expect(placeSelectMenu(trigger(20), natural(20, 400), { width: 900, height: 160 }))
      .toEqual({ left: 560, top: 56, width: 160, maxHeight: 96, up: false });
  });

  it("moves left or right to stay in the window, and is never wider than it", () => {
    expect(placeSelectMenu(trigger(100, 820), natural(100, 120, 820), window).left).toBe(900 - 8 - 160);
    expect(placeSelectMenu(trigger(100, 0), natural(100, 120, -40), window).left).toBe(8);
    expect(placeSelectMenu(trigger(100), natural(100, 120, 0, 1200), window)).toMatchObject({ left: 8, width: 900 - 16 });
  });
});
