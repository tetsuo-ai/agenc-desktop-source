import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { shownWords } from "../../../../shared/strangersWords.js";
import { DeliveryAddresses, DeliveryText } from "./DeliveryText.js";

const A = "agenc://artifact/a", B = "agenc://artifact/b";
const html = (addresses: readonly string[]) => renderToStaticMarkup(createElement(DeliveryAddresses, { addresses }));
const summary = (markup: string) => /<summary>(.*?)<\/summary>/.exec(markup)?.[1];
const rows = (markup: string) => [...markup.matchAll(/<p [^>]*>Result file (.*?)<\/p>/g)].map(match => match[1]);

it.each([
  ["one address", [A], "Details (1 result file address)", [A]],
  ["one address three times", [A, A, A], "Details (1 result file address)", [A]],
  ["two addresses", [A, B], "Details (2 result file addresses)", [A, B]],
  ["repeats between others, in first-seen order", [B, A, B, A, B], "Details (2 result file addresses)", [B, A]],
  // Only exact repeats are one address: another case or a space at the end may be another file.
  ["addresses that only look alike", [A, A.toUpperCase(), `${A} `], "Details (3 result file addresses)", [A, A.toUpperCase(), `${A} `]],
])("counts and lists distinct addresses: %s", (_name, addresses, words, listed) => {
  const markup = html(addresses);
  expect(summary(markup)).toBe(words);
  expect(rows(markup)).toEqual(listed);
});

it("shows nothing for an empty list, alone or beside a text", () => {
  expect(html([])).toBe("");
  expect(renderToStaticMarkup(createElement(DeliveryText, { text: "Done.", also: [] }))).not.toContain("<details");
});

it("keeps markup, links and hidden characters as plain words nobody can click", () => {
  const markup = '<a href="https://example.test/">open</a><img src=x>';
  const web = "https://example.test/report.pdf";
  const hidden = "agenc://artifact/\u202egnp.exe";
  expect(shownWords(hidden)).not.toBe(hidden);
  const out = html([markup, web, hidden, markup]);
  expect(summary(out)).toBe("Details (3 result file addresses)");
  expect(rows(out)).toEqual(["&lt;a href=&quot;https://example.test/&quot;&gt;open&lt;/a&gt;&lt;img src=x&gt;", web, shownWords(hidden)]);
  expect(out).not.toMatch(/<(a|button|img)\b/);
});
