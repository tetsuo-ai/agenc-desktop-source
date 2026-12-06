import { describe, expect, it } from "vitest";

import {
  PERMISSION_OPTIONS,
  permissionOptionsFor,
} from "../src/renderer/src/components/SettingsView.js";

describe("permissionOptionsFor", () => {
  it("offers only Bypass permissions on Windows, where Core refuses the sandboxed modes", () => {
    expect(permissionOptionsFor("win32").map((option) => option.value)).toEqual([
      "bypassPermissions",
    ]);
  });

  it("offers every mode on macOS and Linux", () => {
    expect(permissionOptionsFor("darwin")).toEqual(PERMISSION_OPTIONS);
    expect(permissionOptionsFor("linux")).toEqual(PERMISSION_OPTIONS);
  });
});
