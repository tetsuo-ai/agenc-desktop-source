import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { COMMAND_OUTPUT_CAP, CommandOutput } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(output: string) {
  const dom = installMiniDom();
  const write = vi.fn(async (_text: string) => {});
  dom.window.agenc = { clipboardWrite: write };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const render = (text: string) => act(async () => {
    root.render(createElement(CommandOutput, { part: {
      id: "s", kind: "command", tool: "Shell", title: "npm test",
      state: "done", output: text, exitCode: 0,
    } }));
  });
  await render(output);
  const click = () => act(async () => { dom.document.querySelectorAll("button").find(node => node.getAttribute("class") === "tl-output-copy")!.dispatchEvent(new MiniEvent("click")); });
  return { dom, write, render, click, close: () => act(async () => root.unmount()) };
}

it("copies only visible plain output and briefly confirms it without moving the terminal", async () => {
  const output = "\x1b[32mOK\x1b[0m\r\n\x1b]8;;https://example.test\x07link\x1b]8;;\x07\t✓\x1b[2K\n";
  const box = await mount(output);
  try {
    vi.useFakeTimers();
    const terminal = box.dom.document.querySelector("pre")!;
    const button = buttonNamed(box.dom, "Copy")!;
    expect(button.getAttribute("type")).toBe("button");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("tabindex")).not.toBe("-1");
    expect(terminal.contains(button)).toBe(false);
    terminal.scrollTop = 48;
    button.focus();
    await box.click();
    expect(box.write).toHaveBeenCalledExactlyOnceWith("OK\nlink\t✓\n");
    expect(button.textContent).toBe("Copied");
    expect(box.dom.document.activeElement).toBe(button);
    await act(async () => { vi.advanceTimersByTime(2000); });
    expect(button.textContent).toBe("Copy");
    expect(terminal.scrollTop).toBe(48);
  } finally { await box.close(); }
});

it("omits Copy until printable output arrives and never copies terminal control payloads", async () => {
  const box = await mount("");
  try {
    expect(box.dom.document.querySelector("button")).toBeNull();
    await box.render("\x1b[0m\x1b]0;title\x07\x1bPdevice control\x1b\\\x9b2J\x00");
    expect(box.dom.document.querySelector("button")).toBeNull();
    await box.render("\x9b31mfirst\x9b0m\x1b(Blast\x9d0;title\x9c\x1b]unfinished");
    await box.click();
    expect(box.write).toHaveBeenCalledExactlyOnceWith("firstlast");
  } finally { await box.close(); }
});

it("respects the displayed output cap, reports a failed write and allows retry", async () => {
  const tail = "x".repeat(COMMAND_OUTPUT_CAP);
  const box = await mount("discard" + tail);
  try {
    box.write.mockRejectedValueOnce(new Error("Unavailable"));
    await box.click();
    expect(buttonNamed(box.dom, "Copy failed")).toBeDefined();
    await box.click();
    expect(box.write).toHaveBeenLastCalledWith(tail);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();
  } finally { await box.close(); }
});

it("keeps printable command lines after a truncated control string on screen and on the clipboard", async () => {
  const box = await mount("before\x1b]0;title\r\n\x1b[32mOK\x1b[0m\x1bPpartial\nfinished");
  try {
    expect(box.dom.document.querySelector("code")!.textContent).toBe("before\nOK\nfinished");
    await box.click();
    expect(box.write).toHaveBeenCalledExactlyOnceWith("before\nOK\nfinished");
  } finally { await box.close(); }
});

it("keeps text after a stray C1 quote byte, including later links and ordinary numbers", async () => {
  const box = await mount("close\x9d then 42\n\x1b]8;;https://example.test\x07details\x1b]8;;\x07");
  try {
    await box.click();
    expect(box.write).toHaveBeenCalledExactlyOnceWith("close then 42\ndetails");
    await box.render("exit \x9d123 results");
    await box.click();
    expect(box.write).toHaveBeenLastCalledWith("exit 123 results");
  } finally { await box.close(); }
});

it("still consumes complete multiline controls and a truncated title at the end", async () => {
  const box = await mount("a\x1bPmulti\nline\x1b\\b\x9d0;some\r\ntitle\x9cc\x1b]8;;partial");
  try {
    await box.click();
    expect(box.write).toHaveBeenCalledExactlyOnceWith("abc");
  } finally { await box.close(); }
});
