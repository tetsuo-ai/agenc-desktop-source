import { describe, expect, it } from "vitest";
import { effectivePermissionMode } from "../src/renderer/src/settings.js";

describe("effectivePermissionMode", () => {
  it("keeps a valid stored mode and falls back to default elsewhere", () => {
    expect(effectivePermissionMode("plan", "darwin")).toBe("plan");
    expect(effectivePermissionMode("acceptEdits", "linux")).toBe("acceptEdits");
    expect(effectivePermissionMode(null, "darwin")).toBe("default");
    expect(effectivePermissionMode("nonsense", "linux")).toBe("default");
  });

  it("uses bypass on Windows, where Core refuses every sandboxed mode", () => {
    expect(effectivePermissionMode(null, "win32")).toBe("bypassPermissions");
    expect(effectivePermissionMode("default", "win32")).toBe("bypassPermissions");
    expect(effectivePermissionMode("plan", "win32")).toBe("bypassPermissions");
  });
});
