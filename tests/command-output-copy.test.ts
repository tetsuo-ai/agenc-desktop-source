import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandOutput } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { ansiPlainText } from "../src/renderer/src/components/timeline/ansi.js";

describe("command output Copy button", () => {
  const part = { id: "s", kind: "command" as const, tool: "Shell", title: "npm test", state: "done" as const };
  const render = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, ...extra } as typeof part }));

  it("copies plain text without colour codes or control sequences", () => {
    expect(ansiPlainText("\x1b[32mPASS\x1b[0m <img>\x1b]8;;https://bad\x07link\x1b]8;;\x07\r\nnext\x1b[2J\x07")).toBe("PASS <img>link\nnext");
    expect(ansiPlainText("\x1b[1;38;2;1;2;3mRGB\x1b[0m normal\x1b[31")).toBe("RGB normal");
  });

  it("adds a native Copy button when there is output, inside a relative wrapper around the unchanged pre", () => {
    const html = render({ output: "\x1b[31mfailed\x1b[0m" });
    expect(html).toContain('<div class="tl-command-body"><button type="button" class="tl-command-copy" aria-label="Copy output">Copy</button><pre class="tl-terminal" tabindex="0"');
    expect(html).not.toContain('tabindex="-1"');
  });

  it.each(["running", "done", "failed", "denied"] as const)("shows no button for %s without output", state => {
    expect(render({ state })).not.toContain("<button");
  });

  it("shows no button when the output is only control sequences", () => {
    expect(render({ output: "\x1b[2J\x1b[H" })).not.toContain("<button");
  });
});
