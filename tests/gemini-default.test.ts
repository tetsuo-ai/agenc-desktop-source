import { afterEach, expect, it, vi } from "vitest";
import { defaultSessionCreationModels } from "../src/renderer/src/defaultSessionModel.js";
import { modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";
import { loadSettings } from "../src/renderer/src/settings.js";

afterEach(() => vi.unstubAllGlobals());

it("uses Gemini 3.8 Flash as the catalog fallback and first picker suggestion", () => {
  const curated = modelsForProvider("gemini");
  expect(curated[0]?.model).toBe("gemini-3.8-flash");
  expect(curated.some(row => row.model === "gemini-3.1-pro-preview")).toBe(true);

  const rows = modelsForPicker({
    providerId: "gemini",
    curated: curated.map(row => ({ id: row.model, label: row.label })),
    discovered: ["gemini-3.1-pro-preview", "gemini-3.8-flash"],
    discoveryCurrent: true,
  });
  expect(rows[0]?.id).toBe("gemini-3.8-flash");
  expect(rows.some(row => row.id === "gemini-3.1-pro-preview")).toBe(true);
});

it("shows the Flash models Google serves, each once", () => {
  // Google sends gemini-3.7-flash to 3.8 Flash and gemini-3.5-flash to 3.6 Flash.
  const ids = modelsForProvider("gemini").map(row => row.model);
  expect(ids).not.toContain("gemini-3.7-flash");
  expect(ids).not.toContain("gemini-3.5-flash");
  for (const served of ["gemini-3.8-flash", "gemini-3.6-flash"]) {
    expect(ids.filter(id => id === served)).toHaveLength(1);
  }
  expect(new Set(ids).size).toBe(ids.length);
});

it.each(["", "gemini-3.1-pro-preview", "gemini-3.8-flash"])(
  "preserves the saved Gemini choice %j when Core defaults to Flash",
  savedModel => {
    const saved = new Map([
      ["agenc-desktop:last-provider", "gemini"],
      ["agenc-desktop:default-model", savedModel],
    ]);
    const setItem = vi.fn();
    vi.stubGlobal("window", {
      localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem },
    });

    const settings = loadSettings();
    expect(settings.defaultProvider).toBe("gemini");
    expect(settings.defaultModel).toBe(savedModel);
    expect(setItem).not.toHaveBeenCalled();
    const creation = defaultSessionCreationModels(settings, {
      defaultProvider: "gemini",
      defaultModel: "gemini-3.8-flash",
      providers: [{ name: "gemini", defaultModel: "gemini-3.8-flash" }],
    });
    expect(creation.requested).toEqual({ provider: "gemini", model: savedModel });
    expect(creation.displayed).toEqual({
      provider: "gemini",
      model: savedModel || "gemini-3.8-flash",
    });
  },
);
