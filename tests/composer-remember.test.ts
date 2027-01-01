import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, MiniElement } from "./helpers/mini-dom.js";

it("remounts New session with only its text and keeps an externally owned message out of storage", async () => {
  const dom = installMiniDom();
  Object.defineProperty(MiniElement.prototype, "defaultValue", { configurable: true, set(this: MiniElement, text: string) { this.value = text; } });
  dom.window.agenc = { platform: "darwin" };
  const writes: string[] = [];
  dom.window.localStorage = { getItem: () => null, setItem: (_: string, value: string) => writes.push(value) };
  const { createRoot } = await import("react-dom/client");
  const { Composer } = await import("../src/renderer/src/components/Composer.js");
  const root = createRoot(dom.document.body as unknown as Element);
  const props = { running: false, disabled: false, onSend: () => true, onStop: () => {} };
  try {
    await act(async () => root.render(createElement(Composer, {
      ...props, welcome: true,
      draftTransfer: { id: "kept", draft: { text: "my question", attachments: ["/private/notes.txt"] } },
    })));
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Composer, { ...props, welcome: true })));
    expect(dom.document.querySelector("textarea")?.value).toBe("my question");
    expect(dom.document.querySelector(".composer-attachment-x")).toBeNull();
    const setValue = vi.fn();
    await act(async () => root.render(createElement(Composer, {
      ...props, textDraft: { key: "external", value: "", setValue },
      draftTransfer: { id: "other", draft: { text: "personal reply", attachments: [] } },
    })));
    expect(setValue).toHaveBeenCalledWith("personal reply");
    dom.window.dispatchEvent(new MiniEvent("pagehide"));
    expect(writes.join("")).toContain("my question");
    expect(writes.join("")).not.toMatch(/personal reply|notes.txt/);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    Reflect.deleteProperty(MiniElement.prototype, "defaultValue");
  }
});
