import { describe, expect, it } from "vitest";
import { windowTitle } from "../src/renderer/src/windowTitle.js";

describe("the window title for the open view", () => {
  it("names an open chat by the sidebar title, and a rename replaces it at once", () => {
    expect(windowTitle("main", "Fix the parser")).toBe("Fix the parser");
    expect(windowTitle("main", "Parser tests")).toBe("Parser tests");
    expect(windowTitle("main", "  Notes  ")).toBe("Notes");
  });

  it("shows AgenC on the start screen", () => {
    expect(windowTitle("main", undefined)).toBe("AgenC");
    expect(windowTitle("main", "")).toBe("AgenC");
    expect(windowTitle("main", "   ")).toBe("AgenC");
  });

  it("shows Settings as that bare name", () => {
    expect(windowTitle("settings", "Fix the parser")).toBe("Settings");
  });

  it("shows Market as that bare name", () => {
    expect(windowTitle("market", "Fix the parser")).toBe("Market");
  });

  it("shows Routines as that bare name", () => {
    expect(windowTitle("routines", undefined)).toBe("Routines");
  });

  it("shows Plugins as that bare name", () => {
    expect(windowTitle("plugins", undefined)).toBe("Plugins");
  });

  it("adds nothing before or after the name", () => {
    for (const title of [
      windowTitle("main", undefined),
      windowTitle("main", "Fix the parser"),
      windowTitle("settings", undefined),
      windowTitle("market", undefined),
      windowTitle("routines", undefined),
      windowTitle("plugins", undefined),
    ]) {
      expect(title).not.toMatch(/AgenC\s+[—–-]|[—–-]\s+AgenC/);
      expect(title.startsWith("AgenC ")).toBe(false);
    }
  });
});
