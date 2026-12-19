// Saved prompts: what is kept, how the composer's list narrows, and
// where inserted text lands. The store itself is exercised against a
// stubbed localStorage, the way a restart would read it back.
import { describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};
vi.stubGlobal("window", { localStorage: storage });

const {
  addSavedPrompt,
  deleteSavedPrompt,
  filterSavedPrompts,
  insertPromptText,
  moveSavedPrompt,
  movedPrompt,
  promptNameFromText,
  sanitizeSavedPrompts,
  savedPromptsNow,
  updateSavedPrompt,
} = await import("../src/renderer/src/savedPrompts.js");

describe("sanitizeSavedPrompts", () => {
  it("keeps named prompts in order", () => {
    expect(sanitizeSavedPrompts([
      { id: "a", name: "Review", text: "Review this change." },
      { id: "b", name: "Brief", text: "Here is the brief." },
    ])).toEqual([
      { id: "a", name: "Review", text: "Review this change." },
      { id: "b", name: "Brief", text: "Here is the brief." },
    ]);
  });

  it("drops damage and names what was left unnamed", () => {
    const clean = sanitizeSavedPrompts([
      null,
      "text",
      { id: "x", name: "Empty", text: "   " },
      { text: "First line\nsecond line" },
      { id: "x", name: "Again", text: "One" },
      { id: "x", name: "Twice", text: "Two" },
    ]);
    expect(clean.map((prompt) => prompt.name)).toEqual(["First line", "Again", "Twice"]);
    expect(new Set(clean.map((prompt) => prompt.id)).size).toBe(3);
  });

  it("reads anything that is not a list as no prompts", () => {
    expect(sanitizeSavedPrompts(null)).toEqual([]);
    expect(sanitizeSavedPrompts({})).toEqual([]);
    expect(sanitizeSavedPrompts("[]")).toEqual([]);
  });
});

describe("promptNameFromText", () => {
  it("takes the first line with words, kept short", () => {
    expect(promptNameFromText("\n\n  Review this  \nmore")).toBe("Review this");
    expect(promptNameFromText("a".repeat(80))).toHaveLength(48);
    expect(promptNameFromText("")).toBe("");
  });
});

describe("filterSavedPrompts", () => {
  const list = [
    { id: "1", name: "Review checklist", text: "Check the tests." },
    { id: "2", name: "Brief", text: "Review the plan first." },
    { id: "3", name: "Greeting", text: "Hello there." },
  ];
  it("keeps the person's order with no query", () => {
    expect(filterSavedPrompts(list, "  ")).toEqual(list);
  });
  it("puts name matches before text matches, ignoring case", () => {
    expect(filterSavedPrompts(list, "REVIEW").map((prompt) => prompt.id)).toEqual(["1", "2"]);
  });
  it("finds nothing for a word that is not there", () => {
    expect(filterSavedPrompts(list, "zebra")).toEqual([]);
  });
});

describe("insertPromptText", () => {
  it("inserts at the cursor", () => {
    expect(insertPromptText("Hello world", 5, 5, " brave")).toEqual({
      value: "Hello brave world",
      caret: 11,
    });
  });
  it("replaces the selection", () => {
    expect(insertPromptText("Hello world", 6, 11, "there")).toEqual({
      value: "Hello there",
      caret: 11,
    });
  });
  it("keeps a multi-line prompt whole", () => {
    expect(insertPromptText("", 0, 0, "one\ntwo")).toEqual({ value: "one\ntwo", caret: 7 });
  });
});

describe("movedPrompt", () => {
  const list = [
    { id: "1", name: "One", text: "1" },
    { id: "2", name: "Two", text: "2" },
    { id: "3", name: "Three", text: "3" },
  ];
  it("moves a step each way", () => {
    expect(movedPrompt(list, "2", -1).map((prompt) => prompt.id)).toEqual(["2", "1", "3"]);
    expect(movedPrompt(list, "2", 1).map((prompt) => prompt.id)).toEqual(["1", "3", "2"]);
  });
  it("stays put at the ends and for an unknown id", () => {
    expect(movedPrompt(list, "1", -1)).toBe(list);
    expect(movedPrompt(list, "3", 1)).toBe(list);
    expect(movedPrompt(list, "nope", 1)).toBe(list);
  });
});

describe("the store", () => {
  it("adds, renames, reorders, deletes, and writes each change down", () => {
    const first = addSavedPrompt("Review", "Review this change.");
    const second = addSavedPrompt("", "Here is the brief.");
    expect(first?.name).toBe("Review");
    expect(second?.name).toBe("Here is the brief.");
    expect(addSavedPrompt("Empty", "  ")).toBeNull();
    expect(savedPromptsNow()).toHaveLength(2);

    updateSavedPrompt(first!.id, "Review checklist", "Review this change well.");
    expect(savedPromptsNow()[0]).toMatchObject({
      name: "Review checklist",
      text: "Review this change well.",
    });
    updateSavedPrompt(first!.id, "Nope", "   ");
    expect(savedPromptsNow()[0]?.name).toBe("Review checklist");

    moveSavedPrompt(second!.id, -1);
    expect(savedPromptsNow().map((prompt) => prompt.id)).toEqual([second!.id, first!.id]);

    // What a restart reads back is what was last written.
    const written = JSON.parse(stored.get("agenc-desktop:saved-prompts") ?? "[]") as unknown;
    expect(sanitizeSavedPrompts(written)).toEqual([...savedPromptsNow()]);

    deleteSavedPrompt(first!.id);
    expect(savedPromptsNow().map((prompt) => prompt.id)).toEqual([second!.id]);
  });
});
