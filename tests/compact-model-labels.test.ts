import { describe, expect, it } from "vitest";

import {
  catalogLabel,
  compactComposerModelLabel,
} from "../src/renderer/src/modelCatalog.js";

describe("compact composer model labels", () => {
  it.each([
    ["gpt-5.6-sol", "5.6 sol"],
    ["gpt-5.6-terra", "5.6 terra"],
    ["gpt-5.6-luna", "5.6 luna"],
    ["gpt-5.5", "5.5"],
    ["gpt-5.4", "5.4"],
    ["gpt-5.4-mini", "5.4 mini"],
    ["gpt-5.3-codex", "5.3 codex"],
    ["gpt-5.3-codex-spark", "5.3 spark"],
    ["gpt-5.2", "5.2"],
    ["gpt-5", "5"],
  ])("shortens OpenAI %s to %s", (model, label) => {
    expect(compactComposerModelLabel("openai", model)).toBe(label);
  });

  it("drops GPT and ChatGPT noise for unknown OpenAI models", () => {
    expect(compactComposerModelLabel("openai", "gpt-reserve")).toBe(
      "reserve",
    );
    expect(compactComposerModelLabel("openai", "chatgpt-4o-latest")).toBe(
      "4o latest",
    );
  });

  it("lowercases non-OpenAI labels without shortening their identity", () => {
    expect(compactComposerModelLabel("grok", "grok-4.6")).toBe("grok 4.6");
    expect(
      compactComposerModelLabel("anthropic", "claude-opus-4-8"),
    ).toBe("claude opus 4.8");
    expect(
      compactComposerModelLabel("anthropic", "claude-opus-5"),
    ).toBe("claude opus 5");
    expect(catalogLabel("claude-fable-5-1", "anthropic")).toBe("Claude Fable 5.1");
    expect(catalogLabel("claude-sonnet-5", "anthropic")).toBe("Claude Sonnet 5");
  });

  it("does not alter the full catalog labels used outside the composer", () => {
    expect(catalogLabel("gpt-5.6-terra")).toBe("GPT-5.6 Terra");
    expect(catalogLabel("grok-4.6")).toBe("Grok 4.6");
  });
});
