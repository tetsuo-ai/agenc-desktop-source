import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const picker = readFileSync(
  new URL(
    "../src/renderer/src/components/ModelPickerDialog.tsx",
    import.meta.url,
  ),
  "utf8",
);

describe("model picker row label", () => {
  it("renders the official label once without repeating its raw model id", () => {
    expect(picker).toContain(
      '<span className="mp-row-name">{model.label}</span>',
    );
    expect(picker).not.toContain('className="mp-row-id"');
  });
});
