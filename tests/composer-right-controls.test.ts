import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const composer = readFileSync(
  new URL("../src/renderer/src/components/Composer.tsx", import.meta.url),
  "utf8",
);
const sessionView = readFileSync(
  new URL("../src/renderer/src/components/SessionView.tsx", import.meta.url),
  "utf8",
);

describe("composer right controls", () => {
  it("keeps the desktop permission control, with no browser renderer to hide it from", () => {
    expect(composer).not.toContain("host permissions");
    expect(composer).toMatch(/chips !== undefined && \([\s\S]*?<PermissionSelector\s+label=\{chips.permissionLabel\}/);
    // The shared phone and browser renderer went with the AgenC sign-in.
    expect(composer).not.toMatch(/\bremote\b/);
  });
  it("keeps a single shared voice/send action after model controls without a divider or recorder", () => {
    const controls = composer.slice(
      composer.indexOf('<div className="composer-icons">'),
    );
    const model = controls.indexOf("<ModelEffortPill");
    const send = controls.indexOf("<ComposerAction");

    expect(model).toBeGreaterThanOrEqual(0);
    expect(send).toBeGreaterThan(model);
    expect(controls).not.toContain("composer-divider");
    expect(composer).not.toContain("WhisperMicButton");
    expect(composer).not.toContain("VoiceRecorder");
    expect(composer).not.toContain("recorderState");
    expect(composer).not.toContain("saveRecording");
  });

  it("does not mount Token Core in the composer", () => {
    expect(composer).not.toContain("accessoryRight");
    expect(sessionView).not.toContain("ContextOrb");
    expect(sessionView).not.toContain("TokenCorePanel");
    expect(sessionView).not.toContain("Token core: context & spend");
  });
});
