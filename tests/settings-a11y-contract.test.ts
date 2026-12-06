import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

describe("settings accessibility contract", () => {
  it("announces the model picker as a labelled modal dialog", () => {
    const picker = read("../src/renderer/src/components/ModelPickerDialog.tsx");
    expect(picker).toMatch(/className=\{`mp-dialog\$\{closing \? " closing" : ""\}`\}\s+role="dialog"\s+aria-modal="true"\s+aria-label="Model picker"/);
  });

  it("marks both Defaults triggers as dialog openers that report their open state", () => {
    const view = read("../src/renderer/src/components/SettingsView.tsx");
    expect(view).toMatch(/className="mp-trigger"\s+type="button"\s+aria-haspopup="dialog"\s+aria-expanded=\{defaultsPicker === "provider"\}/);
    expect(view).toMatch(/className="mp-trigger"\s+type="button"\s+aria-haspopup="dialog"\s+aria-expanded=\{defaultsPicker === "model"\}/);
  });

  it("exposes the avatar tiles' selected state and names the upload tile", () => {
    const picker = read("../src/renderer/src/components/AvatarPicker.tsx");
    expect(picker).toContain('aria-pressed={choice.kind === "default" && choice.index === index}');
    expect(picker).toContain('aria-pressed={choice.kind === "custom"}');
    expect(picker).toContain('aria-label="Use a local image"');
  });

  it("typing a default project folder no longer flips New sessions to Project folder", () => {
    const view = read("../src/renderer/src/components/SettingsView.tsx");
    expect(view).toContain('onChange={(event) => set("defaultCwd", event.target.value)}');
    // Browse keeps the flip: a picked folder is a project choice.
    expect(view).toMatch(/defaultCwd: picked,\s+defaultProjectMode: "project",/);
  });
});
