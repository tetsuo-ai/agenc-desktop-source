import { describe, expect, it } from "vitest";
import { typeGoesToComposer, type TypingScene } from "./typeToComposer.js";

const scene = (over: Partial<TypingScene> = {}): TypingScene => ({
  key: "h", modified: false, composing: false, handled: false,
  focusTakesTyping: false, focusIsBox: false, focusIsControl: false, boxUsable: true, overlayOpen: false, textSelected: false,
  ...over,
});

describe("typing anywhere goes to the message box", () => {
  it("moves a plain character, including a space, to the box", () => {
    expect(typeGoesToComposer(scene())).toBe(true);
    expect(typeGoesToComposer(scene({ key: " " }))).toBe(true);
  });
  it("leaves shortcuts, named keys and IME composition alone", () => {
    expect(typeGoesToComposer(scene({ modified: true }))).toBe(false);
    for (const key of ["Enter", "Tab", "ArrowUp", "Escape", "Backspace", "Dead", "Process"]) {
      expect(typeGoesToComposer(scene({ key }))).toBe(false);
    }
    expect(typeGoesToComposer(scene({ composing: true }))).toBe(false);
    expect(typeGoesToComposer(scene({ handled: true }))).toBe(false);
  });
  it("never takes keys from another field, an open dialog or menu, or a text selection", () => {
    expect(typeGoesToComposer(scene({ focusTakesTyping: true }))).toBe(false);
    expect(typeGoesToComposer(scene({ overlayOpen: true }))).toBe(false);
    expect(typeGoesToComposer(scene({ textSelected: true }))).toBe(false);
  });
  it("does nothing when the box already has focus or cannot be used", () => {
    expect(typeGoesToComposer(scene({ focusIsBox: true }))).toBe(false);
    expect(typeGoesToComposer(scene({ boxUsable: false }))).toBe(false);
  });
});

describe("a focused control keeps the keys it uses", () => {
  it("lets Space press the focused button or radio, while letters still go to the box", () => {
    expect(typeGoesToComposer(scene({ key: " ", focusIsControl: true }))).toBe(false);
    expect(typeGoesToComposer(scene({ key: "h", focusIsControl: true }))).toBe(true);
  });
  it("leaves type-ahead lists and menus their letters", () => {
    expect(typeGoesToComposer(scene({ key: "a", focusTakesTyping: true }))).toBe(false);
  });
});
