/** Details behind a delivery copies one result file address at a time, as plain text, and says how that went. */
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeliveryAddresses, DeliveryText } from "../src/renderer/src/components/market/DeliveryText.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const FIRST = "agenc://artifact/sha256/aa11";
const SECOND = "ipfs://example.test/second%20file?part=<2>&name=a b";
const LONG = `agenc://artifact/sha256/${"f".repeat(4_000)}`;

let dom: ReturnType<typeof installMiniDom>;
let stop: (() => void) | null = null;
const clipboardWrite = vi.fn<(text: string) => Promise<void>>();
const openExternal = vi.fn();
const marketCall = vi.fn();
const open = vi.fn();
const fetch = vi.fn();

beforeEach(() => {
  dom = installMiniDom();
  clipboardWrite.mockReset().mockResolvedValue(undefined);
  for (const spy of [openExternal, marketCall, open, fetch]) spy.mockReset();
  dom.window.agenc = { clipboardWrite, openExternal, marketCall };
  dom.window.open = open;
  vi.stubGlobal("fetch", fetch);
});

afterEach(async () => {
  await act(async () => stop?.());
  stop = null;
  vi.unstubAllGlobals();
});

async function render(addresses: readonly string[]) {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  stop = () => root.unmount();
  await act(async () => root.render(createElement(DeliveryAddresses, { addresses })));
  return {
    box,
    buttons: () => box.querySelectorAll("button"),
    feedback: () => box.querySelectorAll('[role="status"]').map(node => node.textContent),
  };
}

const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });

function nothingOpenedOrFetched() {
  for (const spy of [openExternal, marketCall, open, fetch]) expect(spy).not.toHaveBeenCalled();
}

describe("copying a result file address from Details", () => {
  it("gives each file a keyboard button named after its own address", async () => {
    const view = await render([FIRST, SECOND]);
    const buttons = view.buttons();
    expect(buttons.map(button => button.textContent)).toEqual(["Copy address", "Copy address"]);
    expect(buttons.map(button => button.getAttribute("aria-label"))).toEqual([`Copy address ${FIRST}`, `Copy address ${SECOND}`]);
    for (const button of buttons) {
      // A native button: Tab reaches it, Enter and Space press it.
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.getAttribute("tabindex")).toBeNull();
      expect(button.hasAttribute("disabled")).toBe(false);
    }
    expect(view.box.querySelectorAll("a")).toHaveLength(0);
    expect(view.feedback()).toEqual(["", ""]);
    expect(clipboardWrite).not.toHaveBeenCalled();
    nothingOpenedOrFetched();
  });

  it("copies only the address of the row pressed, and says so on that row", async () => {
    const view = await render([FIRST, SECOND]);
    const [first, second] = view.buttons() as [MiniElement, MiniElement];
    second.focus();
    await click(second);
    expect(clipboardWrite.mock.calls).toEqual([[SECOND]]);
    expect(view.feedback()).toEqual(["", "Address copied"]);
    expect(dom.document.activeElement).toBe(second);
    expect(second.textContent).toBe("Copy address");

    await click(first);
    expect(clipboardWrite.mock.calls).toEqual([[SECOND], [FIRST]]);
    // The clipboard now holds the first address, so the second row no longer claims it.
    expect(view.feedback()).toEqual(["Address copied", ""]);
    nothingOpenedOrFetched();
  });

  it("claims no success before the clipboard answers", async () => {
    let answer = () => {};
    clipboardWrite.mockImplementation(() => new Promise<void>(resolve => { answer = resolve; }));
    const view = await render([FIRST]);
    await click(view.buttons()[0]!);
    expect(view.feedback()).toEqual([""]);
    await act(async () => answer());
    expect(view.feedback()).toEqual(["Address copied"]);
  });

  it("copies a long address whole", async () => {
    const view = await render([LONG]);
    expect(view.buttons()[0]!.getAttribute("aria-label")).toBe(`Copy address ${LONG}`);
    await click(view.buttons()[0]!);
    expect(clipboardWrite.mock.calls).toEqual([[LONG]]);
    expect(view.box.textContent).toContain(`Result file ${LONG}`);
    expect(view.box.querySelector("p")!.style.overflowWrap).toBe("anywhere");
    expect(view.feedback()).toEqual(["Address copied"]);
    nothingOpenedOrFetched();
  });

  it("says on that row that the clipboard refused, and can be tried again", async () => {
    clipboardWrite.mockRejectedValueOnce(new Error("Write permission denied"));
    const view = await render([FIRST, SECOND]);
    await click(view.buttons()[1]!);
    expect(view.feedback()).toEqual(["", "Could not copy the address"]);
    expect(view.box.textContent).not.toContain("Address copied");

    await click(view.buttons()[1]!);
    expect(clipboardWrite.mock.calls).toEqual([[SECOND], [SECOND]]);
    expect(view.feedback()).toEqual(["", "Address copied"]);
    nothingOpenedOrFetched();
  });

  it("shows hidden characters in the text and the button's name, and copies the address as it is", async () => {
    const hidden = `${FIRST}${String.fromCodePoint(0x202e)}gnp.exe`;
    const view = await render([hidden]);
    const button = view.buttons()[0]!;
    expect(view.box.querySelector("p")!.textContent).toBe(`Result file ${FIRST}[1 hidden character]gnp.exe`);
    expect(button.getAttribute("aria-label")).toBe(`Copy address ${FIRST}[1 hidden character]gnp.exe`);
    await click(button);
    expect(clipboardWrite.mock.calls).toEqual([[hidden]]);
  });

  it("has no button and copies nothing for an empty list", async () => {
    const view = await render([]);
    expect(view.buttons()).toHaveLength(0);
    expect(view.feedback()).toEqual([]);
    expect(view.box.textContent).toBe("Details");
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(createElement(DeliveryText, { text: "Done.", also: [] }))).not.toContain("<details");
    nothingOpenedOrFetched();
  });
});
