import { describe, expect, it } from "vitest";
import { CARET_STYLES, resolveCaretStyle } from "./caretStyle.js";

describe("caret styles", () => {
  it("exposes exactly the five current style IDs in study order", () => {
    expect(CARET_STYLES.map((style) => style.value)).toEqual([
      "pill",
      "liquid",
      "underline",
      "block",
      "ibeam",
    ]);
  });

  it.each(CARET_STYLES.map((style) => style.value))(
    "resolves the current ID %s to itself",
    (value) => {
      expect(resolveCaretStyle(value)).toBe(value);
    },
  );

  it("resolves the current underline ID to underline in its own right", () => {
    expect(resolveCaretStyle("underline")).toBe("underline");
  });

  it.each([
    ["an unknown string", "blink"],
    ["an obsolete style name", "bar"],
    ["a differently-cased current ID", "PILL"],
    ["a current ID with surrounding spaces", " pill "],
    ["an empty string", ""],
    ["a whitespace-only string", "   "],
  ])("falls back to underline for %s", (_label, value) => {
    expect(resolveCaretStyle(value)).toBe("underline");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an object wrapping a valid ID", { value: "pill" }],
    ["an empty object", {}],
    ["an array holding a valid ID", ["pill"]],
    ["a number", 3],
    ["a boolean", true],
  ])("falls back to underline for %s", (_label, value) => {
    expect(resolveCaretStyle(value)).toBe("underline");
  });

  it("the fallback is always the underline style, never undefined", () => {
    for (const value of ["nope", "", null, undefined, {}, [], 0, false]) {
      expect(resolveCaretStyle(value)).toBe("underline");
    }
  });
});
