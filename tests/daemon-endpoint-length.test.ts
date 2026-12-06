import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDaemonSocketPath } from "../src/vendor/agenc-sdk/socket";

describe("Desktop daemon endpoint compatibility", () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

  it.each(["linux", "darwin"] as const)("preserves a short %s home", platform => {
    expect(resolveDaemonSocketPath({ AGENC_HOME: "/tmp/short-home" }, undefined, platform))
      .toBe(join("/tmp/short-home", "daemon.sock"));
  });

  it.each(["linux", "darwin"] as const)("uses native separators for a default home with %s limits", platform => {
    const userHome = join("/tmp", "short-home");
    expect(resolveDaemonSocketPath({}, userHome, platform))
      .toBe(join(userHome, ".agenc", "daemon.sock"));
  });

  it.skipIf(process.platform === "win32").each([ ["linux", 107], ["darwin", 103] ] as const)(
    "uses Core's canonical hash and private fallback on %s",
    (platform, limit) => {
      const root = mkdtempSync(join(tmpdir(), "desktop-endpoint-"));
      roots.push(root);
      const home = join(root, "long-home-".repeat(14));
      const canonicalHome = join(realpathSync(root), "long-home-".repeat(14));
      const identity = createHash("sha256").update(canonicalHome).digest("hex");
      const endpoint = resolveDaemonSocketPath({ AGENC_HOME: home }, undefined, platform);
      expect(endpoint).toBe(`/tmp/agenc-${process.getuid!()}/${identity}.sock`);
      expect(Buffer.byteLength(endpoint)).toBeLessThanOrEqual(limit);
      expect(resolveDaemonSocketPath({ AGENC_HOME: home, XDG_RUNTIME_DIR: "/different" }, undefined, platform)).toBe(endpoint);
    },
  );

  it("preserves Windows named-pipe identity", () => {
    const home = String.raw`C:\Users\Test\.agenc`;
    const hash = createHash("sha256").update(home.toLowerCase()).digest("hex");
    expect(resolveDaemonSocketPath({ AGENC_HOME: home }, undefined, "win32"))
      .toBe(`\\\\.\\pipe\\agenc-daemon-${hash}`);
  });
});
