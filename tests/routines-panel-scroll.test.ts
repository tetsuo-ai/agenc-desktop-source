import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const read = (path: string): Promise<string> =>
  readFile(resolve(repoRoot, path), "utf8");

/**
 * The routines pane is rendered inside `<section class="panel
 * routines-workspace-panel">`. `.panel` sets `overflow: clip`, and
 * `routines.css` sets `overflow: auto` on the same element to make the pane
 * scroll. Both were a single class, so neither out-specified the other and the
 * winner came down to the order the bundler happened to emit them in. In the
 * shipped app `.panel` landed later and won, so the routine editor was clipped
 * at the fold: on an 900px-tall window the Create button sat at y=915 and
 * there was no way to scroll to it.
 *
 * Order is not something this file can assert, and the Electron harness links
 * the two sheets the other way round, so it cannot reproduce it either. What
 * makes the fix hold regardless of order is specificity, which is what this
 * pins.
 */
describe("routines workspace panel scrolling", () => {
  it("out-specifies the clipping .panel rule rather than relying on sheet order", async () => {
    // Comments carry the words this test looks for, so they go first.
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const [routines, styles] = (
      await Promise.all([
        read("src/renderer/routines.css"),
        read("src/renderer/styles.css"),
      ])
    ).map(stripComments);

    // The premise: .panel really does clip, so the conflict is real.
    const panelRule = /(^|\})\s*\.panel\s*\{[^}]*\}/m.exec(styles)?.[0] ?? "";
    expect(panelRule, "styles.css .panel rule").toMatch(/overflow:\s*clip/);

    // The rule that has to win, and the selector it wins with.
    const scroller = /([^{}]*\.routines-workspace-panel[^{}]*)\{([^}]*)\}/.exec(routines);
    expect(scroller, "routines.css .routines-workspace-panel rule").not.toBeNull();
    const [, selector, body] = scroller!;
    expect(body).toMatch(/overflow:\s*auto/);
    // One class ties with `.panel` and leaves the outcome to bundle order.
    expect(
      selector!.trim(),
      "must carry more than the single class so it beats .panel by specificity",
    ).not.toBe(".routines-workspace-panel");
    expect(selector).toContain("html:root");
  });
});
