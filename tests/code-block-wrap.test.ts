/**
 * Per-block Wrap on a chat-look code block. The initial state is the
 * document element's code-wrap class (Settings > Appearance > Wrap long lines).
 * Rendering Markdown is enough; the rest of the app is not mounted.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown, TimelineAnswerContext, codeBlockWrapped, nextCodeWrapOverride } from "../src/renderer/src/components/Markdown.js";

function render(text: string, timeline = false): string {
  const markdown = createElement(Markdown, { text, live: false });
  return renderToStaticMarkup(timeline ? createElement(TimelineAnswerContext.Provider, { value: true }, markdown) : markdown);
}

function switchOn(): void {
  vi.stubGlobal("window", { agenc: { timeline: true } });
}

function rootClass(className: string): void {
  vi.stubGlobal("document", { documentElement: { className } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("code block wrap choice", () => {
  it("starts wrapped only from the code-wrap class, not a longer token", () => {
    expect(codeBlockWrapped("code-wrap", null)).toBe(true);
    expect(codeBlockWrapped("theme-dark code-wrap code-linenos", null)).toBe(true);
    expect(codeBlockWrapped(" code-wrap ", null)).toBe(true);
    expect(codeBlockWrapped("", null)).toBe(false);
    expect(codeBlockWrapped("theme-dark code-linenos", null)).toBe(false);
    expect(codeBlockWrapped("code-wrap-on", null)).toBe(false);
    expect(codeBlockWrapped("not-code-wrap", null)).toBe(false);
  });

  it("lets one block turn wrap off or on without following the setting until it matches again", () => {
    expect(codeBlockWrapped("code-wrap", false)).toBe(false);
    expect(codeBlockWrapped("", true)).toBe(true);
    expect(nextCodeWrapOverride("code-wrap", true)).toBe(false);
    expect(nextCodeWrapOverride("", false)).toBe(true);
    expect(nextCodeWrapOverride("code-wrap", false)).toBeNull();
    expect(nextCodeWrapOverride("theme-dark", true)).toBeNull();
  });
});

describe("Wrap on a chat-look code block", () => {
  const fence = "```js\nconst a = 1;\n" + "x".repeat(400) + "\n```";

  it("starts pressed and wrapped when Wrap long lines is on", () => {
    switchOn();
    rootClass("theme-dark code-wrap code-linenos");
    const html = render(fence, true);
    expect(html).toContain('<button class="code-wrap" aria-pressed="true" title="Wrap long lines">Wrap</button>');
    expect(html).toContain("code-block has-header code-wrap-on");
    expect(html).not.toContain("code-wrap-off");
    const header = /<div class="code-header">[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
    expect(header.indexOf('class="code-wrap"')).toBeGreaterThan(-1);
    expect(header.indexOf('class="code-wrap"')).toBeLessThan(header.indexOf('class="code-copy"'));
    expect(html.slice(html.indexOf("<pre>"), html.indexOf("</pre>"))).not.toContain("<button");
    expect(html.match(/class="code-line"/g)).toHaveLength(2);
    expect(html).toContain("x".repeat(400));
  });

  it("starts unpressed when the setting is off, so the button can wrap that block only", () => {
    switchOn();
    rootClass("theme-dark code-linenos");
    const html = render(fence, true);
    expect(html).toContain('<button class="code-wrap" aria-pressed="false" title="Wrap long lines">Wrap</button>');
    expect(html).toContain("code-wrap-off");
    expect(html).not.toContain("code-wrap-on");
  });

  it("leaves the code block markup unchanged when the timeline switch is off", () => {
    rootClass("code-wrap");
    for (const timeline of [false, true]) {
      const html = render(fence, timeline);
      expect(html, `timeline ${timeline}`).not.toContain("code-wrap");
      expect(html).not.toContain(">Wrap<");
      expect(html).toContain("code-copy");
    }
  });

  it("still copies the fence source, not a wrapped display", () => {
    const source = readFileSync(new URL("../src/renderer/src/components/Markdown.tsx", import.meta.url), "utf8");
    expect(source).toContain("navigator.clipboard.writeText(code)");
    expect(source).not.toContain("clipboard.writeText(code.replace");
  });
});
