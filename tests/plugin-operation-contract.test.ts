import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

import {
  createPluginBridgeFields,
  pluginInstall,
  pluginSetEnabled,
  pluginUninstall,
  pluginUpdate,
} from "../src/main/daemon/plugins.js";
import { pluginErrorMessage } from "../src/renderer/src/components/plugins/pluginError.js";

function mockBridge() {
  const runAgencCli = vi.fn(async () => "");
  return { bridge: createPluginBridgeFields(runAgencCli), runAgencCli };
}

const INSTALLED_IDS = [
  "iot-builder",
  "iot-builder@agenc-plugins",
  "@agenc/iot-builder@other-marketplace",
] as const;
const SCOPES = [undefined, "user", "project", "local"] as const;

describe.each(INSTALLED_IDS)("plugin operation identity %s", (installedId) => {
  it.each(SCOPES)("updates the exact installed id with scope %s", async (scope) => {
    const { bridge, runAgencCli } = mockBridge();
    await pluginUpdate(bridge, installedId, scope);

    expect(runAgencCli).toHaveBeenCalledExactlyOnceWith(
      ["plugin", "update", installedId, ...(scope === undefined ? [] : ["--scope", scope])],
      { timeoutMs: 5 * 60_000 },
    );
  });

  it.each(SCOPES)("uninstalls the exact installed id with scope %s", async (scope) => {
    const { bridge, runAgencCli } = mockBridge();
    await pluginUninstall(bridge, installedId, scope);

    expect(runAgencCli).toHaveBeenCalledExactlyOnceWith(
      ["plugin", "uninstall", installedId, ...(scope === undefined ? [] : ["--scope", scope])],
    );
  });

  it.each([true, false])("sets enabled=%s using the exact installed id", async (enabled) => {
    const { bridge, runAgencCli } = mockBridge();
    await pluginSetEnabled(bridge, installedId, enabled);

    expect(runAgencCli).toHaveBeenCalledExactlyOnceWith(
      ["plugin", enabled ? "enable" : "disable", installedId],
    );
  });
});

describe("marketplace installation identity", () => {
  it.each(["iot-builder@agenc-plugins", "@agenc/iot-builder@agenc-plugins"])(
    "keeps the qualified catalog identifier %s for installation",
    async (catalogId) => {
      const { bridge, runAgencCli } = mockBridge();
      await pluginInstall(bridge, catalogId);

      expect(runAgencCli).toHaveBeenCalledExactlyOnceWith(
        ["plugin", "marketplace", "install", catalogId, "--product", "desktop"],
        { timeoutMs: 5 * 60_000 },
      );
    },
  );

  // Owner, 2026-11-22: only AgenC's own catalog is offered and installed.
  it.each([
    "iot-builder@other-marketplace",
    "iot-builder",
    "@agenc-plugins",
    "agenc-plugins@claude-plugins-official",
    "iot-builder@agenc-plugins-fork",
  ])("never installs %s, which is not from AgenC's own catalog", async (pluginId) => {
    const { bridge, runAgencCli } = mockBridge();
    await expect(pluginInstall(bridge, pluginId)).rejects.toThrow("Only plugins from AgenC's own catalog can be installed.");
    expect(runAgencCli).not.toHaveBeenCalled();
  });

  it("propagates a failed update without retrying another scope or stripping its id", async () => {
    const { bridge, runAgencCli } = mockBridge();
    const error = new Error("plugin is not installed in user scope: iot-builder@other-marketplace");
    runAgencCli.mockRejectedValueOnce(error);

    await expect(pluginUpdate(bridge, "iot-builder@other-marketplace"))
      .rejects.toBe(error);
    expect(runAgencCli).toHaveBeenCalledExactlyOnceWith(
      ["plugin", "update", "iot-builder@other-marketplace"],
      { timeoutMs: 5 * 60_000 },
    );
  });
});

describe("plugin action error presentation", () => {
  it("removes Electron and CLI wrappers while preserving the actionable Core error", () => {
    const error = new Error("Error invoking remote method 'agenc:pluginUpdate': Error: agenc: plugin is not installed in user scope: iot-builder");
    expect(pluginErrorMessage(error)).toBe("plugin is not installed in user scope: iot-builder");
  });

  it("accepts a wrapped string error without an extra Error prefix", () => {
    expect(pluginErrorMessage("Error invoking remote method 'agenc:pluginUninstall': agenc: plugin is not installed in project scope: iot-builder"))
      .toBe("plugin is not installed in project scope: iot-builder");
  });

  it.each(["Plugin source is unavailable", new Error("Plugin source is unavailable")])(
    "keeps an already clean failure message", (error) => {
      expect(pluginErrorMessage(error)).toBe("Plugin source is unavailable");
    },
  );
});
