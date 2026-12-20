import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ansiPlainText } from "../src/renderer/src/components/timeline/ansi.js";
import { CommandOutput, COMMAND_OUTPUT_CAP } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const part = { id: "s", kind: "command" as const, tool: "Shell", title: "npm test", state: "done" as const };

describe("ansiPlainText", () => {
  it("drops color codes and other controls and keeps the visible characters", () => {
    expect(ansiPlainText("\x1b[1;38;2;1;2;3mRGB\x1b[0mnormal\x1b[38;5;196mred\x1b[2J\x1b]0;title\x07\x1b[31")).toBe("RGBnormalred");
    expect(ansiPlainText("\x1b[32mPASS\x1b[0m <img>\x1b]8;;https://bad\x07link\x1b]8;;\x07")).toBe("PASS <img>link");
    expect(ansiPlainText("a\r\nb\rc\x07")).toBe("a\nb\nc");
    expect(ansiPlainText("keep\ttab")).toBe("keep\ttab");
    expect(ansiPlainText("")).toBe("");
    expect(ansiPlainText("plain")).toBe("plain");
  });
});

describe("command output copy", () => {
  const render = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, ...extra } }));

  it("shows a tabbable Copy button only when the box has output", () => {
    const html = render({ output: "\x1b[32mPASS\x1b[0m", state: "running" });
    expect(html).toContain('<div class="tl-command-bar"><button type="button">Copy</button></div><pre class="tl-terminal"');
    expect(html).not.toContain("Waiting for output");
    expect(html).not.toContain("tabindex=\"-1\"");
    for (const state of ["running", "done", "failed", "denied"] as const) {
      const empty = render({ state });
      expect(empty).toContain(state === "running" ? "Waiting for output…" : "No output reported.");
      expect(empty).not.toContain(">Copy<");
      expect(empty).not.toContain(">Copied<");
    }
    expect(render({ output: "\x1b[2J\x1b]0;title\x07" })).not.toContain(">Copy<");
    expect(render({ output: "No output reported." })).toContain(">Copy<");
    expect(render({ output: "Waiting for output…" })).toContain(">Copy<");
  });

  it("copies the visible tail without color codes, then returns the label to Copy", async () => {
    vi.resetModules();
    const dom: MiniDom = installMiniDom();
    const copied: string[] = [];
    const timers: Array<() => void> = [];
    dom.window.agenc = { clipboardWrite: async (text: string) => { copied.push(text); } };
    const { createRoot } = await import("react-dom/client");
    const { CommandOutput: Output } = await import("../src/renderer/src/components/timeline/CommandOutput.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const plain = `${"x".repeat(COMMAND_OUTPUT_CAP - 11)}ok`;
    const visible = `\x1b[32m${plain}\x1b[0m`;
    const output = `DROP\x1b[31m${visible}`;
    await act(async () => { root.render(createElement(Output, { part: { ...part, output, outputDropped: true } })); });
    dom.window.setTimeout = (callback: () => void) => { timers.push(callback); return 1; };
    const button = buttonNamed(dom, "Copy");
    expect(button?.getAttribute("type")).toBe("button");
    expect(button?.hasAttribute("tabindex")).toBe(false);
    expect(dom.document.querySelector(".tl-terminal")?.querySelector("button")).toBeNull();
    expect(dom.document.querySelector(".tl-terminal")?.textContent).toBe(plain);
    await act(async () => { button!.dispatchEvent(new MiniEvent("click")); });
    expect(copied).toEqual([plain]);
    expect(copied[0]).not.toContain("DROP");
    expect(copied[0]).not.toMatch(/\x1b/);
    expect(buttonNamed(dom, "Copied")?.textContent).toBe("Copied");
    expect(timers).toHaveLength(1);
    await act(async () => { timers[0]!(); });
    expect(buttonNamed(dom, "Copy")?.textContent).toBe("Copy");
    expect(buttonNamed(dom, "Copied")).toBeUndefined();
    await act(async () => { root.unmount(); });
  });
});

afterEach(() => { vi.unstubAllGlobals(); });
