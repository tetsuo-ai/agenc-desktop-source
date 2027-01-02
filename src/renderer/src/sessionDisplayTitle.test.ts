// Older builds saved titles with "…" on the end. Only that last mark goes; the user's own text stays.
import { describe, expect, it } from "vitest";
import { displayTitle } from "./sessionMeta.js";

describe("session titles on screen", () => {
  it.each([
    ["Fix the login page…", "Fix the login page"],
    ["Fix the login page…   ", "Fix the login page"],
    ["Fix the login page…\t\n", "Fix the login page"],
    ["…", ""],
  ])("drops the final ellipsis of %j", (saved, shown) => {
    expect(displayTitle(saved)).toBe(shown);
  });

  it("drops only the last of several, and keeps a space before it", () => {
    expect(displayTitle("Wait……")).toBe("Wait…");
    expect(displayTitle("Wait… what…")).toBe("Wait… what");
    expect(displayTitle("Fix the …")).toBe("Fix the ");
  });

  it.each([
    ["an ellipsis inside", "Rename a…z to b"],
    ["an ellipsis before a closing mark", "Why…?"],
    ["ASCII dots", "Fix the login page..."],
    ["ASCII dots and spaces", "Fix the login page...  "],
    ["trailing spaces only", "Fix the login page  "],
    ["no text", ""],
    ["an emoji at the end", "Ship it 🚀"],
    ["a joined emoji at the end", "Family trip 👩‍👧"],
  ])("leaves a title with %s as it is", (_name, title) => {
    expect(displayTitle(title)).toBe(title);
  });

  it("keeps an emoji that stands before the ellipsis whole", () => {
    expect(displayTitle("Ship it 🚀… ")).toBe("Ship it 🚀");
  });
});
