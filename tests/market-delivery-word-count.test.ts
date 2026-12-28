import type { ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, type MiniElement } from "./helpers/mini-dom.js";

let page: MiniElement;
let render: (view: ReactElement) => Promise<void>;

beforeEach(async () => {
  const dom = installMiniDom();
  const bridge = { marketCall: vi.fn(), marketSaveFile: vi.fn(), marketSaveReadFile: vi.fn(), openExternal: vi.fn() };
  dom.window.agenc = bridge;
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  page = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(page as unknown as Element);
  render = async view => { await act(async () => root.render(view)); };
  return async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    expect(request).not.toHaveBeenCalled();
    for (const call of Object.values(bridge)) expect(call).not.toHaveBeenCalled();
  };
});

const counts = () => page.querySelectorAll('output[aria-label="Delivery word count"]').map(node => node.textContent);

it("counts only nonempty tokens in the text when requested, leaving the separate link in Details", async () => {
  const { createElement } = await import("react");
  const { DeliveryText } = await import("../src/renderer/src/components/market/DeliveryText.js");
  const text = "  first\tsecond!\r\n\nhttps://example.test/inline  ";
  const also = ["https://example.test/file"];
  await render(createElement(DeliveryText, { text, also }));
  expect(page.querySelector("output")).toBeNull();

  await render(createElement(DeliveryText, { text, also, showWordCount: true }));
  expect(counts()).toEqual(["3 words"]);
  expect(page.querySelector("pre.market-delivery")?.textContent).toBe(text);
  expect(page.querySelector("details")?.textContent).toContain(also[0]);

  await render(createElement(DeliveryText, { text: " \t\n  ", also, showWordCount: true }));
  expect(counts()).toEqual(["0 words"]);
});

it("counts verified manifest text once, excluding file previews and unverified text", async () => {
  const { createElement } = await import("react");
  const { DeliveryManifest } = await import("../src/renderer/src/components/market/DeliveryManifest.js");
  const file = { name: "notes.txt", type: "text/plain", bytes: 9, sha256: "a".repeat(64) };
  const props = { text: "Done.", files: [file], previews: new Map([[file.name, "Two words"]]),
    repairs: [], verified: true, reviewEndsAt: null, onRead: vi.fn(async () => {}), onRetry: vi.fn() };
  await render(createElement(DeliveryManifest, props));
  expect(counts()).toEqual(["1 word"]);
  expect(page.querySelector("pre.market-request")?.textContent).toBe(props.text);
  expect(page.querySelector("pre.market-delivery")?.textContent).toBe("Two words");

  await render(createElement(DeliveryManifest, { ...props, text: null }));
  expect(counts()).toEqual([]);
  await render(createElement(DeliveryManifest, { ...props, verified: false }));
  expect(counts()).toEqual([]);
  expect(props.onRead).not.toHaveBeenCalled();
  expect(props.onRetry).not.toHaveBeenCalled();
});
