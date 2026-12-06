import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { ChildView } from "../src/renderer/src/components/timeline/ChildView.js";
import { CommandOutput } from "../src/renderer/src/components/timeline/CommandOutput.js";

function answer(text: string) {
  return renderToStaticMarkup(createElement(Transcript, {
    timeline: true, streaming: false, cwd: "/project",
    items: [{ kind: "assistant", id: "answer", text }],
  }));
}

it("labels and offers copy on plain and JavaScript fences without offering Run", () => {
  const html = answer("```\nHTTP/1.1 304\n```\n\n```js\nfetch(url)\n```");
  expect(html.match(/class="code-header"/g)).toHaveLength(2);
  expect(html).toContain('class="code-header-language">text<');
  expect(html.match(/class="code-copy"/g)).toHaveLength(2);
  expect(html).not.toContain('class="code-run"');
});

it("renders task markers as read-only checkboxes and keeps ordinary bullets", () => {
  const html = answer("- [X] Write tests\n- [ ] Ship it\n- [link](https://example.org)\n\n1. [ ] Publish");
  expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).toContain('href="https://example.org"');
  expect(html).not.toContain("[ ]");
});

it("keeps a local page as prose until the project file is verified", () => {
  const html = answer("Compare `index.html` with https://example.org.");
  expect(html).not.toContain('Open index.html in another application');
  expect(html).toContain('class="inline">index.html<');
  expect(html).toContain('example.org');
});

it("renders inline formatting in a child result", () => {
  const html = renderToStaticMarkup(createElement(ChildView, { onClose: () => {}, part: {
    id: "child", callId: "call", type: "child", agent: { kind: "agenc" }, task: "Count files", state: "done",
    result: "The `ls` lists **3** entries.", usage: { mark: "missing" },
  } }));
  expect(html).toContain("<strong>3</strong>");
  expect(html).toContain('class="inline">ls</code>');
});

it("keeps the command title in the disclosure and shows only a reported exit", () => {
  const part = { id: "step", kind: "command", tool: "Shell", title: "Ran npm test", state: "failed", output: "failed" } as const;
  const render = (exitCode?: number) => renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, ...(exitCode !== undefined ? { exitCode } : {}) } }));
  expect(render()).not.toContain(">Ran npm test<");
  expect(render()).not.toContain("Exit code not reported");
  expect(render(2)).toContain("Exit code 2");
});

it("keeps the model's numbers when a code block splits a numbered list", () => {
  const html = answer("1. Add the function:\n```js\nexport const a = 1;\n```\n2. Add the test.\n\n3. Run npm test.");
  expect(html.match(/<ol( start="\d+")?>/g)).toEqual(["<ol>", '<ol start="2">', '<ol start="3">']);
  const off = renderToStaticMarkup(createElement(Transcript, { streaming: false, items: [{ kind: "assistant", id: "a", text: "2. Off stays as before." }] }));
  expect(off).not.toContain("start=");
});
