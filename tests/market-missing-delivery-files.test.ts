import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MissingDeliveryFiles, type CheckedDeliveryFiles } from "../src/renderer/src/components/market/MissingDeliveryFiles.js";
import { outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";

const first = `${"a".repeat(60)}.txt`;
const second = `${"a".repeat(60)}.csv`;
const acceptance = [outputAgreementCriterion({ requiredFiles: [first, second], allowTextOnly: false })];
const show = (checked?: CheckedDeliveryFiles) =>
  renderToStaticMarkup(createElement(MissingDeliveryFiles, { acceptance, files: [], checked }));

it("counts two missing files and lists each long name in full, with room to wrap", () => {
  const html = show({ missingRequiredFiles: [first, second] });
  expect(html).toContain('role="status">2 files are missing.');
  expect(html).toContain(`<ul aria-label="Missing delivery files"><li>${first}</li><li>${second}</li></ul>`);
  expect(show()).toBe(html);
  const css = readFileSync(new URL("../src/renderer/market.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.market-job-panel > \.market-warn\[role="status"\] \{[^}]*overflow-wrap: anywhere;/);
});

it("falls back to the original message when only one required file is missing", () => {
  const files = [{ name: first, type: "text/plain", bytes: 10, sha256: "a".repeat(64) }];
  expect(renderToStaticMarkup(createElement(MissingDeliveryFiles, { acceptance, files, checked: undefined })))
    .toBe(`<p class="market-warn" role="status">Missing: ${second}</p>`);
});

it("shows hidden characters in wallet names and gives an unavailable check priority over the list", () => {
  const name = "notes\u202e.txt";
  expect(show({ missingRequiredFiles: [name, second] })).toContain("<li>notes[1 hidden character].txt</li>");
  expect(show({ missingRequiredFiles: [name] })).toContain("Missing: notes[1 hidden character].txt");
  expect(show({ fileCheckUnavailable: true, verifiedFiles: [name], missingRequiredFiles: [first, second] }))
    .toBe('<p class="market-warn" role="status">Market verified notes[1 hidden character].txt earlier. The store could not verify the entry or its files. Check again when it responds.</p>');
});
