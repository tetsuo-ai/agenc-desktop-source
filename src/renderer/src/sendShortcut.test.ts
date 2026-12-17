import { expect, it } from "vitest";
import { sendKeys, sendsMessage } from "./sendShortcut.js";

const enter = { key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
it("keeps the default and Shift+Enter behavior", () => {
  expect(sendsMessage(enter, false, "linux")).toBe(true);
  expect(sendsMessage({ ...enter, shiftKey: true }, false, "linux")).toBe(false);
  expect(sendKeys(false, "darwin")).toEqual(["Enter"]);
});
it.each(["linux", "win32", "darwin"])("matches the tooltip and only sends on the chosen chord on %s", platform => {
  const mac = platform === "darwin";
  const chord = { ...enter, ctrlKey: !mac, metaKey: mac };
  expect(sendKeys(true, platform)).toEqual([mac ? "Cmd" : "Ctrl", "Enter"]);
  expect(sendsMessage(enter, true, platform)).toBe(false);
  expect(sendsMessage(chord, true, platform)).toBe(true);
  expect(sendsMessage({ ...chord, shiftKey: true }, true, platform)).toBe(false);
  expect(sendsMessage({ ...chord, key: "a" }, true, platform)).toBe(false);
  expect(sendsMessage({ ...enter, ctrlKey: mac, metaKey: !mac }, true, platform)).toBe(false);
});
