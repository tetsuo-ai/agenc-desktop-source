import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";
import { runtimeAbortText } from "./Transcript.js";
import type { ResolvedMessagePath } from "../filePathLinks.js";

const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype",
  "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "__defineGetter__", "__lookupGetter__"];
const realFile = { path: "/workspace/src/example.ts", media: false };
const render = (text: string, filePaths: Readonly<Record<string, ResolvedMessagePath>>, inertLinks = false) =>
  renderToStaticMarkup(createElement(Markdown, { text, filePaths, inertLinks, onFileClick: () => {} }));

describe("message text used as dictionary keys", () => {
  for (const populated of [false, true]) {
    it(`renders prototype names literally with a ${populated ? "populated" : "empty"} plain IPC map`, () => {
      const paths: Readonly<Record<string, ResolvedMessagePath>> = populated ? { "src/example.ts": realFile } : {};
      const html = render([...names, "src/example.ts"].map(name => `\`${name}\``).join(" "), paths);
      for (const name of names) expect(html).toContain(`<code class="inline">${name}</code>`);
      if (populated) {
        expect(html).toContain('class="message-file-link" title="/workspace/src/example.ts"');
        expect(html).toContain(">example.ts</button>");
      } else {
        expect(html).not.toContain("message-file-link");
        expect(html).toContain('<code class="inline">src/example.ts</code>');
      }
    });
  }

  it("ignores inherited file hits in inline code, bare paths, and markdown links", () => {
    const inherited = Object.create({ "src/example.ts": realFile });
    const html = render("`src/example.ts` src/example.ts [source](src/example.ts)", inherited);
    expect(html).not.toContain("message-file-link");
    expect(html).toContain('<code class="inline">src/example.ts</code>');
    expect(html).toContain("source");
    const own = render("`src/example.ts` src/example.ts [source](src/example.ts)", { "src/example.ts": realFile });
    expect(own.match(/class="message-file-link"/g)).toHaveLength(3);
  });

  it("accepts genuine own prototype-name file hits without banning their names", () => {
    const paths = Object.fromEntries(names.map(name => [name, { path: `/workspace/${name}`, media: false }]));
    const text = names.map(name => `\`${name}\``).join(" ");
    const html = render(text, paths);
    for (const name of names) expect(html).toContain(`>${name}</button>`);
    expect(render(text, paths, true)).not.toContain("message-file-link");
  });

  it("does not treat prototype names as code languages or runtime abort reasons", () => {
    const unknown = render("```foobar\nplain source\n```", {});
    for (const name of names) {
      expect(runtimeAbortText(name)).toBeNull();
      for (const tag of [name, `file.${name}`]) {
        const html = render(`\`\`\`${tag}\nplain source\n\`\`\``, {});
        expect(html).toBe(unknown);
        const text = html.replace(/<[^>]*>/g, "");
        expect(text).toContain("plain source");
        expect(text).not.toContain("This message could not be displayed");
      }
    }
    expect(runtimeAbortText("provider_switched")).toContain("model was switched");
  });
});
