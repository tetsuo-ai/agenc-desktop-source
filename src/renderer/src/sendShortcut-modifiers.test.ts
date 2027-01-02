import { expect, it } from "vitest";
import { sendsMessage } from "./sendShortcut.js";

const enter = { key: "Enter", altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };

it.each([
  { platform: "darwin", right: "metaKey", wrong: "ctrlKey" },
  { platform: "linux", right: "ctrlKey", wrong: "metaKey" },
])("requires the exact send chord on $platform even with extra modifiers", ({ platform, right, wrong }) => {
  const chord = { ...enter, [right]: true };
  expect(sendsMessage(enter, false, platform)).toBe(true);
  expect(sendsMessage(enter, true, platform)).toBe(false);
  expect(sendsMessage(chord, true, platform)).toBe(true);
  expect(sendsMessage({ ...enter, [wrong]: true }, true, platform)).toBe(false);
  expect(sendsMessage({ ...chord, [wrong]: true }, true, platform)).toBe(false);
  expect(sendsMessage({ ...chord, altKey: true }, true, platform)).toBe(false);
  expect(sendsMessage({ ...chord, shiftKey: true }, true, platform)).toBe(false);
  expect(sendsMessage({ ...chord, key: "Tab" }, true, platform)).toBe(false);
});
