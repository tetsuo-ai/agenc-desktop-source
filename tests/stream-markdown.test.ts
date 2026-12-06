import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/renderer/src/components/Markdown.js";
import { parseMarkdownStream, type MarkdownStream } from "../src/renderer/src/streamMarkdown.js";
import { proseBlocks } from "../src/renderer/src/markdownBlocks.js";
import { splitRichTextBlocks } from "../src/renderer/src/richText.js";
import type { IpcEvent } from "../src/shared/types.js";

const render = (text: string, incremental: boolean) => renderToStaticMarkup(createElement(Markdown, {
  text, incremental, runSessionId: "s", runMessageId: "m", runPlatform: "linux", terminalAvailable: true,
}));

describe("finished timeline messages", () => {
  for (const file of ["timeline2/core-0.19.18-on", "timeline2/core-0.19.18-off", "tl-caps/tlcore-turns"]) {
    it("matches the recorded messages in " + file, () => {
      const answers = new Set<string>();
      for (const line of readFileSync(new URL("./fixtures/" + file + ".jsonl", import.meta.url), "utf8").trim().split("\n")) {
        const { ipc } = JSON.parse(line) as { ipc?: IpcEvent };
        if (ipc?.kind === "turn-event" && ipc.event.type === "message_committed") answers.add(ipc.event.text);
        if (ipc?.kind === "turn-result" && ipc.result.finalMessage) answers.add(ipc.result.finalMessage);
      }
      expect(answers.size).toBeGreaterThan(0);
      for (const answer of answers) expect(render(answer, true)).toBe(render(answer, false));
    });
  }
  it("shares the table cell limit across paragraphs and fences", () => {
    const row = "|" + " x |".repeat(200);
    const table = [row, "|" + " - |".repeat(200), ...Array<string>(99).fill(row)].join("\n");
    const source = [table, "```ts\nconst n = 2;\n```", table, "| A | B |\n|---|---|\n|x|y|"].join("\n\n");
    expect(render(source, true)).toBe(render(source, false));
  });
});

const samples = [
  "a\n\n## head\nA\nand B\n\n- one\n- two\n\nquote\n> quoted\n\n|k|v|\n|-|-|\n|x|y|",
  "para\n# heading\n- list\n2. ordered\n> quote\nfollow\n|x|\n|-|\n# header | table cell\n---\nlast",
  "before\r\n\r\n ~~~~bash\r\necho hello\r\n~~~\r\n\r\n    ~~~~\r\n  ~~~~\r\nafter\n",
  "math before $$abc\n\nextra\n```js\nconst a = 7;\n```\nafter",
  "plain\n\n[`first\n\n$$ignored$$`](https://demo.test)\n\n$$x\n\ny$$\n\nlast",
  "[across\n\n$$label$$](https://example.com)\n\n\\[ a\n\nb \\]\n\ninline `$price`",
  "```bash\necho hello\n```",
  "first\n\n```latex\nfinite",
  "$$x$$\n\n".repeat(132),
];
function canonical(source: string) {
  return splitRichTextBlocks(source).flatMap(block => block.type === "text"
    ? proseBlocks(block.text).map(text => ({ ...block, text }))
    : [block]);
}
it("keeps the canonical blocks at chunk boundaries, rewrites and EOF", () => {
  for (const source of samples) {
    expect(render(source, true)).toBe(render(source, false));
    let plan: MarkdownStream | undefined;
    for (let end = 1; end <= source.length; end += 3) {
      const prefix = source.slice(0, end);
      plan = parseMarkdownStream(prefix, plan);
      expect(plan.blocks).toEqual(canonical(prefix));
    }
    expect(parseMarkdownStream("replacement\n\n```\nnew tail", plan)).toEqual(parseMarkdownStream("replacement\n\n```\nnew tail"));
  }
});
it("reuses sealed block identities while a later paragraph grows", () => {
  const prefix = "Report\n\n```ts\nconst n = 7;\n```\n";
  const old = parseMarkdownStream(prefix + "sta");
  const next = parseMarkdownStream(prefix + "status", old);
  expect(old.stableEnd).toBe(prefix.length);
  expect(next.blocks[0]).toBe(old.blocks[0]);
  expect(next.blocks[1]).toBe(old.blocks[1]);
  expect(next.blocks.at(-1)?.text).toBe("status");
});
