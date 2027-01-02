// 0.1.37: a job that names one text file, delivered as plain text, as the marketplace's command line does. The person
// reads the text and decides. A single missing file otherwise still reads "Missing: ...".
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { outputAgreementCriterion } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { MissingDeliveryFiles } from "./MissingDeliveryFiles.js";

const acceptance = [outputAgreementCriterion({ requiredFiles: ["result.md"], allowTextOnly: false })];
const shown = (checked: Parameters<typeof MissingDeliveryFiles>[0]["checked"]) =>
  renderToStaticMarkup(createElement(MissingDeliveryFiles, { acceptance, files: [], checked }));

it("a plain text that may be the one file asks the person to read it before they pay", () => {
  expect(shown({ missingRequiredFiles: ["result.md"], textAsFile: true })).toBe(
    '<p class="market-warn" role="status">No separate result.md came with this delivery. The text below may be that file. Read it before you pay.</p>');
});

it("a delivery that cannot be the file says what is missing", () => {
  expect(shown({ missingRequiredFiles: ["result.md"] })).toBe('<p class="market-warn" role="status">Missing: result.md</p>');
  expect(shown(undefined)).toBe('<p class="market-warn" role="status">Missing: result.md</p>');
  expect(shown({ missingRequiredFiles: [] })).toBe("");
});

it("warns about a file without a name, even with no file check from an older wallet", () => {
  const acceptance = [outputAgreementCriterion({ requiredFiles: [], allowTextOnly: false })];
  const show = (checked: Parameters<typeof MissingDeliveryFiles>[0]["checked"]) =>
    renderToStaticMarkup(createElement(MissingDeliveryFiles, { acceptance, files: [], checked }));
  expect(show(undefined)).toContain("This job asks for a file");
  expect(show({ missingRequiredFiles: ["at least one file"], textAsFile: true })).toContain("Read it before you pay.");
});
