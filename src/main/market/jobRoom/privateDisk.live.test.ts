/**
 * B's private input disk in a real room: the host-made disk reaches the guest
 * unchanged, the privileged importer reports the receipt on the status
 * channel, and the job's user can read the file but not change it.
 *
 *   AGENC_JOB_ROOM_ASSETS=<system files built from B's guest tree>
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { privateRoomInbox, verifiedImport } from "./jobExchange.js";
import { closeRoom, loadRoomAssets, openRoom, roomArch, runInRoom } from "./room.js";
import { testRoom } from "./testRoom.js";

const room = testRoom();
const hash = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");

describe.skipIf(room.skip !== null)(`a private input disk in the room${room.skip ? ` (${room.skip})` : ""}`, () => {
  it("is verified by the guest and mounted read-only", async () => {
    const roomId = "a".repeat(64), salt = "b".repeat(64), body = "private-" + hash(String(Date.now())).slice(0, 12) + "\n";
    const file = { name: "in.txt", bytes: body.length, sha256: hash(body), base64: Buffer.from(body).toString("base64") };
    const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", salt, 1, hash(""), [[file.name, file.bytes, file.sha256]]]));
    const { image, receipt } = privateRoomInbox({ version: 1, required: true, commitment }, roomId, { files: [file], version: 1, salt, text: "" });
    const acknowledged: string[] = [];
    const dir = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "private-disk-"));
    const assets = await loadRoomAssets(room.assetsDir!, roomArch(room.host!), room.pin!);
    const open = await openRoom(room.host!, assets, join(dir, "room"));
    try {
      open.privateInput = { image, expected: receipt, acknowledge: async (line) => { verifiedImport(line, receipt); acknowledged.push(line); } };
      const result = await runInRoom(open, "cat /inbox/in.txt; id -u; (echo x >> /inbox/in.txt) 2>/dev/null && echo WRITABLE || echo READ_ONLY", 60);
      expect(result.failure, JSON.stringify(result)).toBeNull();
      expect(result.importReceipt).toBe(`imported ${roomId} ${receipt.manifest} 1`);
      expect(acknowledged).toHaveLength(1);
      expect(result.output).toContain(body.trim());
      expect(result.output).toContain("READ_ONLY");
      expect(result.output).not.toContain("WRITABLE");
    } finally {
      await closeRoom(open);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
