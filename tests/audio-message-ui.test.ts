import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const transcript = readFileSync(
  new URL(
    "../src/renderer/src/components/Transcript.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const composer = readFileSync(
  new URL(
    "../src/renderer/src/components/Composer.tsx",
    import.meta.url,
  ),
  "utf8",
);

describe("audio message player", () => {
  it("uses app-native accessible playback and seeking controls", () => {
    const component = transcript.match(
      /function AudioMessage[\s\S]*?\n}\n\n\/\*\*/,
    )?.[0];
    expect(component).toBeDefined();
    expect(component).not.toContain("controls");
    expect(component).toContain('"Pause voice note"');
    expect(component).toContain('"Play voice note"');
    expect(component).toContain('aria-label="Seek voice note"');
    expect(component).toContain("requestAnimationFrame");
    expect(component).toContain("audio-message-wave-played");
    expect(component).toContain('"Voice note unavailable"');
    expect(component).toContain('{unavailable ? "unavailable" : "0:00 / --:--"}');
    expect(component).not.toContain("hideOnError(event)");
  });

  it("keeps typed voice copy and the player compact without printing the transcript", () => {
    expect(transcript).toContain('className={`msg-user-wrap${hasVoice ? " has-voice"');
    // A voice note without typed copy gets no bubble; typed copy is the only text in it.
    expect(transcript).toContain("const bubble = hasVisibleCopy || pictures.length > 0 ? (");
    expect(transcript).toContain('{hasVisibleCopy && <div className="msg-user-text">');
    expect(transcript).not.toContain('className="msg-voice-transcript"');
    expect(transcript).not.toContain("presentation.transcript");
    expect(styles).toMatch(/\.msg-user-wrap\.has-voice\s*\{[\s\S]*?gap: 6px;/);
    expect(styles).toMatch(/\.media-figure\.audio\s*\{[\s\S]*?width: min\(360px,/);
  });

  it("uses the neutral app palette and honors reduced motion", () => {
    const playerStyles = styles.slice(styles.indexOf(".media-figure.audio"));
    expect(playerStyles).toContain("color-mix(in srgb, var(--text)");
    expect(playerStyles).toContain("var(--wrapper)");
    expect(playerStyles).not.toMatch(/#(?:2f8cff|ff6a3d|ef5f6c|7267f5)/i);
    expect(playerStyles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.audio-message-play/,
    );
  });

  it("keeps retry and remove as separate voice-note actions", () => {
    expect(composer).toContain('className="composer-attachment-retry"');
    expect(composer).toContain('aria-label="Retry transcription"');
    expect(styles).toMatch(
      /\.composer-attachment-retry,[\s\S]*?\.composer-attachment\.audio > \.composer-attachment-x/,
    );
  });
});
