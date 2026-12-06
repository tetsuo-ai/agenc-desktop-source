import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const settings = readFileSync(resolve(import.meta.dirname, "..", "src/renderer/src/components/SettingsView.tsx"), "utf8");
const about = settings.slice(settings.indexOf('section === "about"'));

it("Settings > About has a Documentation row for Core and a Source code row for Desktop", () => {
  expect(settings).toContain('docs: { name: "Documentation", desc: "AgenC Core guides and source on GitHub."');
  expect(settings).toContain('source: { name: "Source code"');
  expect(settings).not.toContain("Guides, issues and source on GitHub");
  const docs = about.slice(about.indexOf("ABOUT_ROWS.docs"), about.indexOf("ABOUT_ROWS.source"));
  expect(docs).toContain('href="https://github.com/tetsuo-ai/agenc-core"');
  const source = about.slice(about.indexOf("ABOUT_ROWS.source"), about.indexOf("ABOUT_ROWS.license"));
  expect(source).toContain('href="https://github.com/tetsuo-ai/agenc-desktop-source"');
  // The same safe link as the Documentation row: a new tab, no opener, no referrer.
  expect(source).toContain('target="_blank"');
  expect(source).toContain('rel="noreferrer noopener"');
});

it("the settings search finds the Source code row by its words", () => {
  expect(settings).toMatch(/source: \{ name: "Source code"[^\n]*also: \[[^\]]*"github"[^\]]*"feedback"/);
});
