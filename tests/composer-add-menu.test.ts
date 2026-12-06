import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const look = readFileSync(
  new URL("../src/renderer/src/look/composer.css", import.meta.url),
  "utf8",
);

describe("composer Add menu", () => {
  it("colors each icon when its row is hovered or keyboard-focused", () => {
    expect(styles).toMatch(
      /\.add-item:hover \.add-icon,\s*\.add-item:focus-visible \.add-icon\s*{\s*color: var\(--brand\);\s*}/,
    );
  });

  it("draws no focus ring on + while its menu is open in the chat look, over the look's ring and the app's", () => {
    // Chromium keeps "+" focus-visible after Escape closed the menu; a click that opened it again drew a ring.
    expect(look).toMatch(
      /:root\.tl-look \.app \[data-chat-composer\] \.add-btn\.on:focus-visible\s*{\s*outline: none;\s*}/,
    );
    // Keyboard focus on a closed "+" keeps the look's ring.
    expect(look).toMatch(/:root\.tl-look \.app \[data-chat-composer\] :is\(\.add-btn, \.mep-pill, \.outside-open-cli, \.composer-mic, \.send-btn\):focus-visible\s*{\s*outline: var\(--look-focus-width\) solid var\(--look-ink-3\);/);
  });
});
