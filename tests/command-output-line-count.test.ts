import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandOutput, COMMAND_OUTPUT_CAP, type CommandOutputProps } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { MiniEvent, buttonNamed, installMiniDom } from "./helpers/mini-dom.js";

const part = (output: string, extra: object = {}) => ({
  id: "step-1", callId: "call-1", title: "npm test", kind: "command", state: "done", output, ...extra,
}) as unknown as CommandOutputProps["part"];
const label = (output: string, extra: object = {}) =>
  renderToStaticMarkup(createElement(CommandOutput, { part: part(output, extra) }))
    .match(/<span class="tl-output-lines">([^<]*)<\/span>/)?.[1] ?? null;

afterEach(() => vi.unstubAllGlobals());

describe("the line count of command output", () => {
  it("is hidden for empty output, including output that is only control codes", () => {
    expect(label("")).toBeNull();
    expect(label("", { state: "running" })).toBeNull();
    expect(label("", { exitCode: 0 })).toBeNull();
    expect(label("\x1b[32m\x1b[0m")).toBeNull();
  });

  it("uses the singular for one line and the plural for more", () => {
    expect(label("ok")).toBe("1 line");
    expect(label("one\ntwo")).toBe("2 lines");
    expect(label("a\n".repeat(1500))).toBe("1,500 lines");
  });

  it("does not count a line after a trailing newline, and keeps blank lines", () => {
    expect(label("ok\n")).toBe("1 line");
    expect(label("\n")).toBe("1 line");
    expect(label("one\n\nthree\n")).toBe("3 lines");
    expect(label("one\n\n")).toBe("2 lines");
  });

  it("treats CRLF as one break", () => {
    expect(label("one\r\ntwo\r\n")).toBe("2 lines");
    expect(label("one\r\n\r\nthree")).toBe("3 lines");
  });

  it("counts neither ANSI codes nor wrapping", () => {
    expect(label("\x1b[31mred\x1b[0m\n\x1b]8;;https://example.test\x07link\x1b]8;;\x07\n")).toBe("2 lines");
    expect(label("x".repeat(5000))).toBe("1 line");
  });

  it("counts only the bounded text that is shown", () => {
    expect(label("dropped\n".repeat(10) + "x".repeat(COMMAND_OUTPUT_CAP - 2) + "\ny")).toBe("2 lines");
  });

  it("sits with the Copy button and leaves the exit status as it was", () => {
    const html = renderToStaticMarkup(createElement(CommandOutput, { part: part("one\ntwo\n", { exitCode: 2 }) }));
    expect(html).toMatch(/<footer class="tl-muted"><span>Exit code 2<\/span><button[^>]*>Copy<\/button><span class="tl-output-lines">2 lines<\/span><\/footer>/);
  });

  it("follows streaming updates and copies the same text it counts", async () => {
    const dom = installMiniDom();
    const writes: string[] = [];
    dom.window.agenc = { clipboardWrite: async (text: string) => { writes.push(text); } };
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const count = () => dom.document.querySelectorAll("span.tl-output-lines").map(node => node.textContent);
    const show = async (output: string) => {
      await act(async () => { root.render(createElement(CommandOutput, { part: part(output, { state: "running" }) })); });
    };
    await show("");
    expect(count()).toEqual([]);
    await show("first");
    expect(count()).toEqual(["1 line"]);
    await show("first\r\n");
    expect(count()).toEqual(["1 line"]);
    await show("first\r\n\x1b[32msecond\x1b[0m\r\n");
    expect(count()).toEqual(["2 lines"]);
    await act(async () => { buttonNamed(dom, "Copy")!.dispatchEvent(new MiniEvent("click")); });
    expect(writes).toEqual(["first\nsecond\n"]);
    expect(count()).toEqual(["2 lines"]);
    await act(async () => root.unmount());
  });
});
