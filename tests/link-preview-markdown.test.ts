import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, bareUrlAt } from "../src/renderer/src/components/Markdown.js";

const render = (text: string, inertLinks = false): string => renderToStaticMarkup(createElement(Markdown, { text, live: false, inertLinks }));

describe("bare URL links", () => {
  it("links a URL without swallowing punctuation", () => {
    const html = render('See (https://example.com/path(a))., then "https://example.com/other"!');
    expect(html).toContain('href="https://example.com/path(a)"');
    expect(html).toContain('href="https://example.com/other"');
    expect(html).toContain('path(a)</a>).,');
    const endings = render("https://example.com/a],;:!?}");
    expect(endings).toContain('href="https://example.com/a"');
    expect(endings).toContain("</a>],;:!?}");
  });
  it("shortens visible text and retains the full URL as a title", () => {
    const url = "https://www.example.com/" + "a".repeat(55);
    const html = render(url);
    expect(html).toContain(`title="${url}"`);
    expect(html).toContain("example.com/" + "a".repeat(33) + "…");
  });
  it("keeps approval previews inert", () => {
    const html = render("https://example.com/path.", true);
    expect(html).not.toContain("<a ");
    expect(html).toContain("https://example.com/path.");
  });
  it("trims a long bracket tail in linear time", () => {
    const source = "https://example.com/path" + ")]}".repeat(30_000);
    const started = performance.now();
    expect(bareUrlAt(source, 0)).toBe("https://example.com/path");
    expect(performance.now() - started).toBeLessThan(100);
  });
  it("keeps a URL label inside its explicit link", () => {
    const html = render("[https://label.example](https://target.example)");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://target.example"');
    expect(html).not.toContain('href="https://label.example"');
  });
});
