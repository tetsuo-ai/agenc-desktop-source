import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const app = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("agents panel controls", () => {
  it("keeps the overlay click-through but makes its real agent button interactive", () => {
    expect(declarations(".ticker-overlay")).toContain("pointer-events: none");
    expect(declarations(".agents-working")).toContain("pointer-events: auto");
  });

  it("provides pointer feedback and a visible keyboard focus ring", () => {
    expect(styles).toMatch(
      /\.agents-working:hover,\s*\.agents-working:active\s*\{[^}]*text-decoration: underline/,
    );
    const focus = declarations(".agents-working:focus-visible");
    expect(focus).toContain("outline: 1px solid currentColor");
    expect(focus).toContain("outline-offset: 3px");
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.agents-working\s*\{[^}]*animation: none/,
    );
  });

  it("releases the context dock before opening agents without closing a floating inspector", () => {
    const open = app.match(
      /const onOpen = \(\): void => \{([\s\S]*?)\};\s*window.addEventListener\("agenc:agents-pane-open", onOpen\)/,
    )?.[1];
    expect(open).toBeDefined();
    expect(open).toMatch(/setSessionContextMode\(\(mode\) => mode === "docked" \? "closed" : mode\)/);
    expect(open).toContain("setAgentsOpen(true)");
    expect(open!.indexOf("setSessionContextMode")).toBeLessThan(open!.indexOf("setAgentsOpen(true)"));
    expect(app).toContain('window.removeEventListener("agenc:agents-pane-open", onOpen)');
  });

  it("clears the open agents state before hiding the shared stack for a pinned inspector", () => {
    const pin = app.slice(
      app.indexOf("const toggleSessionContextPinned = useCallback("),
      app.indexOf("const openSessionContextActivity = useCallback("),
    );
    expect(pin).toContain("setAgentsOpen(false)");
    expect(pin.indexOf("setAgentsOpen(false)")).toBeLessThan(pin.indexOf("setSideMounted(false)"));
    expect(pin.indexOf("setAgentsOpen(false)")).toBeLessThan(pin.indexOf('setSessionContextMode("docked")'));
  });
});
