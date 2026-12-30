import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LinkCard } from "../src/renderer/src/components/LinkCard.js";
import { buttonNamed, installMiniDom, MiniElement, MiniEvent, MiniNode, type MiniDom } from "./helpers/mini-dom.js";

const target = "https://example.com/page";
const size = { width: 150, height: 70 };
let dom: MiniDom;
let root: Root;
let container: MiniElement;
let trigger = { left: 0, top: 0 };
let zoom = "1";
const openExternal = vi.fn(async () => {});
const onOpenInPane = vi.fn();

async function mount(timeline = false): Promise<void> {
  dom = installMiniDom();
  zoom = "1";
  openExternal.mockClear();
  onOpenInPane.mockClear();
  vi.stubGlobal("Node", MiniNode);
  vi.stubGlobal("getComputedStyle", () => ({ zoom }));
  dom.window.agenc = { timeline, openExternal, linkTitle: async () => null };
  // Mocked geometry: the "Open in" button is 70 by 30 wherever a test puts it.
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => Object.assign(create(tag), { offsetWidth: size.width, offsetHeight: size.height });
  vi.spyOn(MiniElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    x: trigger.left, y: trigger.top, ...trigger, width: 70, height: 30, right: trigger.left + 70, bottom: trigger.top + 30,
  }));
  const { createRoot } = await import("react-dom/client");
  container = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(container as unknown as Element);
  await act(async () => root.render(createElement(LinkCard, { target, onOpenInPane, linkPreviews: false })));
}

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = () => container.querySelector(".link-card-open-btn")!;
const menu = () => dom.document.querySelector(".link-card-menu");
const fire = (node: MiniNode, event: MiniEvent) => act(async () => { node.dispatchEvent(event); });
const open = () => fire(button(), new MiniEvent("click"));
const at = () => {
  const { top, left, right, maxHeight } = menu()!.style;
  return { top, left, right: right || undefined, maxHeight: maxHeight || undefined };
};
const viewport = (width: number, height: number) => Object.assign(dom.window, { innerWidth: width, innerHeight: height });

describe("link card menu placement", () => {
  for (const timeline of [false, true]) {
    describe(timeline ? "with the timeline look" : "with the classic look", () => {
      it("sits under the button, right edges aligned, when there is room", async () => {
        await mount(timeline);
        trigger = { left: 600, top: 100 };
        await open();
        expect(at()).toEqual({ top: "136px", left: "520px" });
      });

      it("opens above the button at the bottom edge", async () => {
        await mount(timeline);
        trigger = { left: 600, top: 760 };
        await open();
        expect(at()).toEqual({ top: "684px", left: "520px" });
      });

      it("is held inside the left edge", async () => {
        await mount(timeline);
        trigger = { left: 10, top: 100 };
        await open();
        expect(at()).toEqual({ top: "136px", left: "8px" });
      });
    });
  }

  it("is held inside the right edge", async () => {
    await mount();
    trigger = { left: 1250, top: 100 };
    await open();
    expect(at().left).toBe("1122px");
  });

  it("keeps the whole menu in a window with room on neither side of the button", async () => {
    await mount();
    viewport(200, 120);
    trigger = { left: 60, top: 40 };
    await open();
    expect(at()).toEqual({ top: "42px", left: "8px" });
  });

  it("scrolls in a window shorter than the menu", async () => {
    await mount();
    viewport(200, 60);
    trigger = { left: 60, top: 15 };
    await open();
    expect(at()).toEqual({ top: "8px", left: "8px", maxHeight: "44px" });
    expect(menu()!.style.overflowY).toBe("auto");
    viewport(200, 400);
    await act(async () => { dom.window.dispatchEvent(new MiniEvent("resize")); });
    expect(at()).toEqual({ top: "51px", left: "8px" });
  });

  it("moves with a resize or a scroll, and stays in the window when the button leaves it", async () => {
    await mount();
    trigger = { left: 600, top: 100 };
    await open();
    viewport(500, 160);
    await act(async () => { dom.window.dispatchEvent(new MiniEvent("resize")); });
    expect(at()).toEqual({ top: "24px", left: "342px" });
    for (const [top, held] of [[-300, "8px"], [900, "82px"]] as const) {
      trigger = { left: 100, top };
      await act(async () => { dom.window.dispatchEvent(new MiniEvent("scroll")); });
      expect(at()).toEqual({ top: held, left: "20px" });
    }
  });

  it("converts measured rectangles under a zoomed preview", async () => {
    await mount();
    zoom = "0.5";
    trigger = { left: 300, top: 50 };
    await open();
    expect(at()).toEqual({ top: "166px", left: "590px" });
  });

  it("opens no address by opening the menu, and keeps Escape, outside presses and both destinations", async () => {
    await mount();
    trigger = { left: 600, top: 760 };
    await open();
    expect(openExternal).not.toHaveBeenCalled();
    expect(onOpenInPane).not.toHaveBeenCalled();

    await act(async () => { dom.window.dispatchEvent(new MiniEvent("keydown", { key: "Escape" })); });
    expect(menu()).toBeNull();
    expect(dom.document.activeElement).toBe(button());

    await open();
    await fire(dom.document.body, new MiniEvent("mousedown"));
    expect(menu()).toBeNull();

    await open();
    await fire(buttonNamed(dom, "This app")!, new MiniEvent("click"));
    expect(onOpenInPane).toHaveBeenCalledExactlyOnceWith(target);
    expect(menu()).toBeNull();

    await open();
    await fire(buttonNamed(dom, "Your browser")!, new MiniEvent("click"));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(target);
    expect(onOpenInPane).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  });

  it("leaves Enter and Space on a menu item to that item, not the card", async () => {
    await mount();
    trigger = { left: 600, top: 100 };
    await open();
    expect(dom.document.activeElement.textContent).toBe("This app");
    await fire(dom.document.activeElement, new MiniEvent("keydown", { key: "ArrowDown" }));
    expect(dom.document.activeElement.textContent).toBe("Your browser");
    for (const key of ["Enter", " "]) {
      const press = new MiniEvent("keydown", { key });
      await fire(buttonNamed(dom, "Your browser")!, press);
      // Not prevented, so the browser goes on to click the focused item.
      expect(press.defaultPrevented).toBe(false);
    }
    await fire(dom.document.activeElement, new MiniEvent("keydown", { key: "Tab" }));
    expect(menu()).toBeNull();
    expect(dom.document.activeElement).toBe(button());
    expect(onOpenInPane).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
