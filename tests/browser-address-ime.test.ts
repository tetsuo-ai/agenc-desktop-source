import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

describe.each([
  { timeline: true, isComposing: true, keyCode: 0 },
  { timeline: false, isComposing: false, keyCode: 229 },
])("browser address with isComposing=$isComposing and keyCode=$keyCode", ({ timeline, isComposing, keyCode }) => {
  it.each(["Enter", "Escape"])("leaves %s to the IME and handles the next press", async key => {
    const { window, document } = installMiniDom();
    Object.assign(document, { getElementById: () => null });
    const browserNavigate = vi.fn(async (_url: string) => {});
    window.agenc = { timeline, browserNavigate, browserBounds() {}, onBrowserSites: () => () => {} };

    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { BrowserPane } = await import("../src/renderer/src/components/BrowserPane.js");
    const root = createRoot(document.body as unknown as Element);
    const url = "https://example.test/start";
    const draft = "  https://example.test/東京  ";
    try {
      await act(async () => root.render(createElement(BrowserPane, {
        state: {
          url, title: "Start", tabs: [], activeTabId: "", viewport: "responsive", visible: false,
          loading: false, canGoBack: false, canGoForward: false, inspecting: false, annotating: false, agentDriving: false,
        },
        wide: false, pulse: 0, onToggleWide() {}, onClose() {},
      })));
      const input = document.querySelector("input.browser-url")!;
      Object.assign(input, { type: "text" });
      const select = vi.spyOn(input, "select");
      const send = (event: MiniEvent) => act(async () => { input.dispatchEvent(event); });
      input.focus();
      await send(new MiniEvent("focusin"));
      await send(new MiniEvent("compositionstart"));
      input.value = draft;
      await send(new MiniEvent("input"));

      const composing = Object.assign(new MiniEvent("keydown", { key }), { isComposing, keyCode });
      await send(composing);
      expect(browserNavigate).not.toHaveBeenCalled();
      expect(input.value).toBe(draft);
      expect(document.activeElement).toBe(input);
      expect(select).not.toHaveBeenCalled();
      expect(composing.defaultPrevented).toBe(false);
      expect(composing.cancelBubble).toBe(false);

      await send(new MiniEvent("compositionend"));
      expect(browserNavigate).not.toHaveBeenCalled();
      expect(input.value).toBe(draft);
      const next = Object.assign(new MiniEvent("keydown", { key }), {
        isComposing: false, keyCode: key === "Enter" ? 13 : 27,
      });
      await send(next);
      if (key === "Enter") {
        expect(browserNavigate.mock.calls).toEqual([[draft.trim()]]);
      } else {
        expect(browserNavigate).not.toHaveBeenCalled();
        expect(input.value).toBe(url);
        if (timeline) expect(select).toHaveBeenCalledOnce();
        else expect(document.activeElement).toBe(document.body);
      }
    } finally {
      await act(async () => root.unmount());
    }
  });
});
