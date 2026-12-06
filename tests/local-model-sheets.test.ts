/**
 * The two sheets the local-model flow raises, as markup.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LocalModelSheet } from "../src/renderer/src/components/LocalModelSheet.js";
import { RuntimeSheet } from "../src/renderer/src/components/RuntimeSheet.js";

describe("declining in the local-model sheets", () => {
  it("does not point at Settings, which cannot set up a model", () => {
    // Settings > Providers lists models already pulled into Ollama; it cannot
    // recommend or download one. The flow's own Retry setup is the way back.
    const models = renderToStaticMarkup(createElement(LocalModelSheet, { candidates: [], onChoose: () => {} }));
    const runtimes = renderToStaticMarkup(
      createElement(RuntimeSheet, { options: [], modelLabel: "qwen3 8B", onChoose: () => {} }),
    );
    expect(models).toContain("Nothing is downloaded.");
    expect(runtimes).toContain("Nothing is installed.");
    expect(models).not.toContain("Settings");
    expect(runtimes).not.toContain("Settings");
  });
});
