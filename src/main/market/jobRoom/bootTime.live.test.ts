import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { closeJobRoom, loadRoomAssets, openJobRoom, readyRoomHost, runInRoom } from "./room.js";
import { agentPins } from "./connected/images.js";
import { codexPins } from "./connected/images.js";
import { acpPins } from "./acp/images.js";
import { piPins } from "./pi/images.js";

// AGENC_BOOT_DIRS lists "claude-code=<dir>,codex=<dir>,acp=<dir>,pi=<dir>": pinned arm64 images to boot in vfkit.
const list = process.env.AGENC_BOOT_DIRS;
const pins = { "claude-code": agentPins, codex: codexPins, acp: acpPins, pi: piPins } as const;
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
it.skipIf(!list)(
  "boots each pinned room and runs a no-op command",
  async () => {
    const host = await readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
    for (const item of list!.split(",")) {
      const [name, dir] = item.split("=") as [keyof typeof pins, string];
      const assets = await loadRoomAssets(dir, arch, pins[name][arch]);
      const times: string[] = [];
      for (let i = 0; i < 3; i++) {
        const root = await mkdtemp(join(tmpdir(), "boot-"));
        const start = Date.now();
        const room = await openJobRoom(host, assets, join(root, "room"));
        const result = await runInRoom(room, "exec true", 60);
        const wall = Date.now() - start;
        await closeJobRoom(room);
        await rm(root, { recursive: true, force: true });
        expect(result.exitCode, JSON.stringify(result)).toBe(0);
        times.push(`${result.ms}/${wall}`);
      }
      console.log(`BOOT ${name} vm_ms/wall_ms: ${times.join(" ")}`);
    }
  },
  600_000,
);
