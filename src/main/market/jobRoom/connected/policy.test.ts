import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentImagePresent, agentPins, codexPins } from "./images.js";
import { describe, expect, it } from "vitest";
import { qemuArgs, ROOM_LIMITS } from "../room.js";
import { vfkitArgs, vzWallProfile } from "../vz.js";
import { roomPermission } from "./run.js";

describe("tools and devices for a connected agent", () => {
  it("allows a foreground room command up to the remaining deadline", () => {
    expect(roomPermission("Bash", { command: "pwd", timeout: 60_000 }, 4)).toEqual({
      behavior: "allow",
      updatedInput: { command: "pwd", timeout: 4000 },
    });
    for (const [tool, args] of [
      ["WebSearch", {}],
      ["Read", { file_path: "/work/a" }],
      ["Bash", { command: "pwd", run_in_background: true }],
      ["Bash", { command: "pwd", dangerouslyDisableSandbox: true }],
      ["Bash", { command: "pwd", new_option: true }],
    ]) {
      expect(roomPermission(tool, args, 30).behavior).toBe("deny");
    }
    expect(roomPermission("Bash", { command: "pwd" }, 0).behavior).toBe("deny");
  });
  it("adds only one raw disk to the VM and only for a model session", () => {
    const paths = {
      kernel: "/room/k",
      rootfs: "/room/base",
      command: "/room/c",
      work: "/room/w",
      inbox: "/room/i",
      initrd: "/room/init",
    };
    const modelDisk = "/room/model.raw";
    for (const [normal, connected] of [
      [qemuArgs(paths, ROOM_LIMITS), qemuArgs(paths, ROOM_LIMITS, true)],
      [vfkitArgs(paths, ROOM_LIMITS), vfkitArgs({ ...paths, modelDisk }, ROOM_LIMITS)],
    ]) {
      expect(normal.join(" ")).not.toContain("jobmodel");
      expect(connected.join(" ")).toContain("jobmodel");
      expect(connected.join(" ")).toContain("init=/agent/init");
      expect(connected.join(" ")).not.toMatch(/virtio-net|virtio-fs|hostfwd|virtio-vsock/);
    }
    expect(vzWallProfile("/room/vfkit", paths)).not.toContain(modelDisk);
    expect(vzWallProfile("/room/vfkit", { ...paths, modelDisk })).toContain('(literal "/room/model.raw")');
  });
  it("offers Claude only when the installed manifest and both file sizes match its pin", () => {
    const base = mkdtempSync(join(tmpdir(), "installed-agent-"));
    const room = join(base, "claude-code");
    const pin = agentPins.x86_64!;
    try {
      mkdirSync(room);
      expect(agentImagePresent(base, "x64")).toBe(false);
      const manifest = join(room, "manifest.json");
      writeFileSync(manifest, JSON.stringify(pin));
      for (const asset of [pin.kernel, pin.rootfs]) {
        const path = join(room, asset.file);
        writeFileSync(path, "");
        truncateSync(path, asset.bytes);
      }
      expect(agentImagePresent(base, "x64")).toBe(true);
      writeFileSync(manifest, JSON.stringify({ ...pin, rootfs: { ...pin.rootfs, sha256: "a".repeat(64) } }));
      expect(agentImagePresent(base, "x64")).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
  it.each([["x64", "x86_64"], ["arm64", "aarch64"]] as const)(
    "requires the matching Codex pin for both Codex choices on %s",
    (arch, imageArch) => {
      const base = mkdtempSync(join(tmpdir(), "installed-codex-"));
      const room = join(base, "codex");
      const pin = codexPins[imageArch]!;
      try {
        mkdirSync(room);
        const manifest = join(room, "manifest.json");
        writeFileSync(manifest, JSON.stringify(pin));
        for (const asset of [pin.kernel, pin.rootfs]) {
          const path = join(room, asset.file);
          writeFileSync(path, "");
          truncateSync(path, asset.bytes);
        }
        for (const choice of ["codex-api", "codex-plan"] as const) {
          expect(agentImagePresent(base, arch, choice)).toBe(true);
          expect(agentImagePresent(base, arch === "x64" ? "arm64" : "x64", choice)).toBe(false);
        }
        expect(agentImagePresent(base, arch, "claude-code")).toBe(false);
        writeFileSync(manifest, JSON.stringify(agentPins[imageArch]));
        expect(agentImagePresent(base, arch, "codex-api")).toBe(false);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
});
