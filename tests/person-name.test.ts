import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanPersonName, PERSON_NAME_MAX_LENGTH, personNameNote } from "../src/shared/personName.js";
import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";

afterEach(() => vi.unstubAllGlobals());

/** A localStorage that keeps what is written, as Desktop's settings do. */
function storage(initial: Record<string, string> = {}): Map<string, string> {
  const saved = new Map(Object.entries(initial));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => { saved.set(key, value); },
    },
  });
  return saved;
}

describe("the person's name", () => {
  it("is trimmed, one line and without control characters", () => {
    expect(cleanPersonName("  Mary  ")).toBe("Mary");
    expect(cleanPersonName("Mary\nJones")).toBe("Mary Jones");
    expect(cleanPersonName("Mary\r\n\tJones")).toBe("Mary Jones");
    expect(cleanPersonName("Pa\u0000ul\u0007")).toBe("Pa ul");
    expect(cleanPersonName("Mary   Jones")).toBe("Mary Jones");
    expect(cleanPersonName("Mary Jones")).toBe("Mary Jones");
    // Reordering marks would show the name differently from what it says.
    expect(cleanPersonName("‮luaP‬")).toBe("luaP");
  });

  it("keeps names in any script and cuts at 60 characters without splitting an emoji", () => {
    expect(cleanPersonName("José Ñúñez")).toBe("José Ñúñez");
    expect(cleanPersonName("山田太郎")).toBe("山田太郎");
    expect(PERSON_NAME_MAX_LENGTH).toBe(60);
    expect(cleanPersonName("a".repeat(80))).toBe("a".repeat(60));
    const emoji = "😀".repeat(70);
    expect([...cleanPersonName(emoji)]).toHaveLength(60);
    expect(cleanPersonName(emoji)).toBe("😀".repeat(60));
    // A cut that lands on a space does not leave it at the end.
    expect(cleanPersonName(`${"a".repeat(59)} b`)).toBe("a".repeat(59));
  });

  it("is no name when it is not a string or only spaces", () => {
    for (const value of [undefined, null, 42, {}, "", "   ", "\n\t"]) expect(cleanPersonName(value)).toBe("");
  });

  it("becomes one neutral sentence for the AI, and nothing when empty", () => {
    expect(personNameNote("Mary")).toBe("The person you are working with is called Mary.");
    expect(personNameNote("  Mary\nJones ")).toBe("The person you are working with is called Mary Jones.");
    expect(personNameNote("")).toBeNull();
    expect(personNameNote("  ")).toBeNull();
    expect(personNameNote(undefined)).toBeNull();
  });
});

describe("the name in Desktop's settings", () => {
  it("is empty by default", () => {
    storage();
    expect(loadSettings().personName).toBe("");
  });

  it("is saved cleaned and read back", () => {
    const saved = storage();
    expect(saveSettings({ ...loadSettings(), personName: "  Mary\nJones  " })).toBe(true);
    expect(saved.get("agenc-desktop:person-name")).toBe("Mary Jones");
    expect(loadSettings().personName).toBe("Mary Jones");
  });

  it("reads a stored value cleaned, whatever wrote it", () => {
    storage({ "agenc-desktop:person-name": `‮  ${"b".repeat(90)}\n` });
    expect(loadSettings().personName).toBe("b".repeat(60));
  });

  it("can be cleared again", () => {
    const saved = storage({ "agenc-desktop:person-name": "Mary" });
    saveSettings({ ...loadSettings(), personName: "" });
    expect(saved.get("agenc-desktop:person-name")).toBe("");
    expect(loadSettings().personName).toBe("");
  });
});

describe("a saved default on the AgenC account's provider", () => {
  it("goes back to Core's default, model and pins included", () => {
    const saved = storage({
      "agenc-desktop:last-provider": "agenc",
      "agenc-desktop:default-model": "deepseek/deepseek-v4-flash",
      "agenc-desktop:pinned-models": JSON.stringify({ agenc: ["deepseek/deepseek-v4-flash"], openai: ["gpt-6.2"] }),
    });
    const settings = loadSettings();
    expect(settings.defaultProvider).toBe("");
    expect(settings.defaultModel).toBe("");
    expect(settings.pinnedModels).toEqual({ openai: ["gpt-6.2"] });
    expect(saved.get("agenc-desktop:last-provider")).toBe("");
    expect(saved.get("agenc-desktop:default-model")).toBe("");
  });

  it("leaves every other provider's default alone", () => {
    const saved = storage({ "agenc-desktop:last-provider": "openai", "agenc-desktop:default-model": "gpt-6.2" });
    const settings = loadSettings();
    expect(settings.defaultProvider).toBe("openai");
    expect(settings.defaultModel).toBe("gpt-6.2");
    expect(saved.get("agenc-desktop:last-provider")).toBe("openai");
  });
});

describe("the home screen", () => {
  it("shows the product line alone, with no greeting line above it", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) });
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} });
    try {
      const { EmptyState } = await import("../src/renderer/src/components/Onboarding.js");
      for (const markup of [renderToStaticMarkup(createElement(EmptyState, { personName: "Mary" })), renderToStaticMarkup(createElement(EmptyState))]) {
        expect(markup).toContain("welcome-title");
        expect(markup).not.toContain("welcome-greeting");
        expect(markup).not.toContain("Mary");
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});
