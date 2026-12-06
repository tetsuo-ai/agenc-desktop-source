import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const pane = readFileSync(
  new URL("../src/renderer/src/components/ProvidersPane.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(
    new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`),
  );
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("providers workspace polish", () => {
  it("uses compact actions inside expanded provider rows", () => {
    const compactActions = declarations(".prov-line > .btn-secondary");
    expect(compactActions).toContain("min-height: 30px");
    expect(compactActions).toContain("padding: 4px 10px");
    expect(compactActions).toContain("font-size: 12.5px");
    expect(compactActions).toContain("line-height: 1.2");
    expect(compactActions).toContain("white-space: nowrap");

    expect(declarations(".btn-primary")).toContain("padding: 8px 16px");
    expect(declarations(".btn-secondary")).toContain("padding: 8px 14px");
  });

  it("shows the quick action only while a provider row is collapsed", () => {
    expect(pane).toContain('state !== "connected" && !open');
  });

  it("falls back to catalog key metadata before Core reports a new provider", () => {
    expect(pane).toContain("entry?.keyEnvVar ?? meta.envVar");
  });

  it("invalidates cached cloud models after any provider key replacement", () => {
    expect(pane).toContain("providerProbeCredentialRevision(");
    expect(pane).toContain(
      "probedCredentialRevisionRef.current !== credentialRevision",
    );
    expect(pane).toContain("setProbe(null)");
  });
});
