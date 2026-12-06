import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({}), listProviderKeys: () => [],
}));
vi.mock("../src/vendor/agenc-sdk/lib/local-endpoint.mjs", () => ({
  agenCDaemonLocalEndpoint: vi.fn(),
}));

import { DaemonBridge } from "../src/main/daemon.js";
import { connect, resolveDaemonSocketPath } from "../src/vendor/agenc-sdk/socket.js";
import { agenCDaemonLocalEndpoint } from "../src/vendor/agenc-sdk/lib/local-endpoint.mjs";

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("keeps snapshots available after endpoint resolution fails and recovers", async () => {
  const home = join("/tmp", "long-home-".repeat(14));
  vi.stubEnv("AGENC_HOME", home);
  const failure = new Error("Refusing non-private AgenC daemon socket directory: expected mode 0700");
  const endpoint = vi.mocked(agenCDaemonLocalEndpoint);
  endpoint.mockImplementation(() => { throw failure; });
  const bridge = new DaemonBridge();

  expect(bridge.snapshot).toMatchObject({
    status: "disconnected", agencHome: home, socketPath: "",
    sessions: [], activeTurns: [], pendingPermissions: [], pendingElicitations: [],
  });
  expect(endpoint).toHaveBeenCalledWith(home, process.platform);
  // Snapshot recovery must not relax the SDK's connection-time validation.
  expect(() => resolveDaemonSocketPath()).toThrow(failure);
  await expect(connect({ autostart: false })).rejects.toThrow(failure);

  const repairedPath = join("/tmp", "agenc-test", "daemon.sock");
  endpoint.mockReturnValue(repairedPath);
  expect(bridge.snapshot.socketPath).toBe(repairedPath);
});
