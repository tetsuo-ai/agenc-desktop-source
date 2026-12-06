import { describe, expect, it } from "vitest";
import { activeSessionPermission, permissionModeFromCore } from "../src/shared/sessionPermission.js";

describe("session permission authority", () => {
  it("uses the global preference only for a new conversation", () => {
    expect(activeSessionPermission(null, "bypassPermissions")).toBe("bypassPermissions");
    expect(activeSessionPermission({}, "bypassPermissions")).toBeUndefined();
    expect(activeSessionPermission({ permissionMode: "default" }, "bypassPermissions")).toBe("default");
    expect(activeSessionPermission({ permissionMode: "bypassPermissions" }, "default")).toBe("bypassPermissions");
  });
  it("maps Core's daemon default without treating unknown modes as authority", () => {
    expect(permissionModeFromCore("unattended")).toBe("default");
    for (const mode of ["default", "plan", "acceptEdits", "bypassPermissions"] as const) {
      expect(permissionModeFromCore(mode)).toBe(mode);
    }
    for (const mode of [undefined, null, "unknown", "bypass", { mode: "bypassPermissions" }]) {
      expect(permissionModeFromCore(mode)).toBeUndefined();
    }
  });
});
