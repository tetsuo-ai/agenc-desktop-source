/**
 * rt12-a bug 4: the Hire and Post forms showed "Private files" with a disabled
 * "Add private files" and "This job needs a room that supports private files."
 * for every seller this computer had not checked. A button that cannot work is
 * not shown: the private files part shows only where it can work, and
 * elsewhere one plain line says what the person can do instead.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrivateInputs, privateFilesElsewhere } from "../src/renderer/src/components/market/PrivateInputs.js";

const props = (supported: boolean, recipient: string | null, posting = false) => ({
  posting, brief: "One haiku about a lighthouse.", criteria: ["Three lines"], recipient, processing: supported ? "On this device" : "Unavailable", supported,
  onApprove: async () => {},
});
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

describe("private files only where they can go", () => {
  // A practice service names no provider room (recipient null) on the Hire form too: the form, not the recipient, picks the words.
  for (const [form, recipient, posting] of [["hire form", "Seller1111", false], ["hire form, practice service", null, false], ["post form", null, true]] as const) {
    it(`shows no file picker that cannot work (${form})`, () => {
      const html = renderToStaticMarkup(createElement(PrivateInputs, props(false, recipient, posting)));
      expect(html).not.toMatch(/type="file"|disabled/u);
      expect(text(html)).not.toMatch(/Add private files|Approve these files|needs a room|Private files Recipient|Model processing|Unavailable/u);
      expect(text(html)).toBe(privateFilesElsewhere(posting));
      expect(text(html)).toMatch(posting ? /posted request/u : /your own agents' services/u);
      expect(text(html)).not.toMatch(/wallet|—/u);
    });
  }
  it("keeps the file picker for a seller whose room this computer checked", () => {
    const html = renderToStaticMarkup(createElement(PrivateInputs, props(true, "Seller1111")));
    expect(html).toMatch(/<input aria-label="Add private files" type="file" multiple=""\/>/u);
    expect(text(html)).toContain("Model processing: On this device");
  });
  it("keeps the release of files already staged, without a picker", () => {
    const preview = { parties: { authority: "Worker1111", claim: "Claim1", generation: "1", room: "Room1", task: "Task1", worker: "W1", claimedAt: "1800000000" },
      keySignature: "sig", processing: "On this device", deadline: Date.now() + 60_000, files: [{ name: "theme.txt", bytes: 49 }] };
    const html = renderToStaticMarkup(createElement(PrivateInputs, { ...props(false, "Worker1111"),
      grant: { preview: preview as never, release: async () => {} } }));
    expect(text(html)).toContain("Release these files");
    expect(html).not.toMatch(/type="file"/u);
  });
});
