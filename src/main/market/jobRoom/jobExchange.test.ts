import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { inboxImage } from "./room.js";
import { checkRoomOutput, privateRoomInbox, verifiedImport } from "./jobExchange.js";

const hash = (x: string) => createHash("sha256").update(x).digest("hex");
it("requires all promised bytes, exposes each omission, and accepts a repaired export", () => {
  const terms = { requiredFiles: ["final.csv"], allowTextOnly: false };
  const skipped = "JOBROOM-EXPORT 1\nSKIP final.csv larger-than-256-kb\nDONE\n";
  expect(checkRoomOutput(skipped, terms)).toEqual({ ready: false, repairs: ["final.csv: larger-than-256-kb", "final.csv: missing promised file"] });
  const bytes = Buffer.from("item,value\napples,3\n");
  const result = checkRoomOutput(`JOBROOM-EXPORT 1\nFILE final.csv ${bytes.length}\n${bytes.toString("base64")}\nEND\nDONE\n`, terms);
  expect(result).toEqual({ ready: true, files: [{ name: "final.csv", bytes }] });
  expect(checkRoomOutput("JOBROOM-EXPORT 1\nDONE", { requiredFiles: [], allowTextOnly: true }).ready).toBe(true);
  expect(checkRoomOutput("JOBROOM-EXPORT 1\nDONE", { requiredFiles: [], allowTextOnly: false }).ready).toBe(false);
});

it.runIf(process.platform !== "win32")("imports the actual inbox disk read-only and verifies the receipt from the guest parser", () => {
  const dir = mkdtempSync(join(tmpdir(), "private-room-test-"));
  try {
    const salt = "d".repeat(64), room = "a".repeat(64), text = "secret source";
    const file = { name: "agenc-private-inputs.json", bytes: text.length, base64: Buffer.from(text).toString("base64"), sha256: hash(text) };
    const manifest = [[file.name, file.bytes, file.sha256]];
    const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", salt, 1, hash(""), manifest]));
    const inputs = { files: [file], version: 1, salt, text: "" };
    const requirement = { version: 1 as const, required: true as const, commitment };
    const { image, receipt } = privateRoomInbox(requirement, room, inputs);
    const unpack = (disk: Buffer, folder: string) => {
      const target = join(dir, folder);
      mkdirSync(target);
      writeFileSync(join(dir, "disk"), disk);
      return execFileSync("python3", ["-I", resolve("src/main/market/jobRoom/guest/inbox.py"), join(dir, "disk"), target], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    };
    const ordinary = [{ name: "agenc-private-inputs.json", bytes: Buffer.from("an ordinary review attachment") }];
    expect(unpack(inboxImage(ordinary), "ordinary")).toBe("");
    expect(readFileSync(join(dir, "ordinary", ordinary[0]!.name))).toEqual(ordinary[0]!.bytes);
    const output = unpack(image, "ok");
    expect(verifiedImport(output, receipt)).toEqual(receipt);
    expect(readFileSync(join(dir, "ok", file.name), "utf8")).toBe(text);
    expect(statSync(join(dir, "ok", file.name)).mode & 0o222).toBe(0);
    expect(output).not.toContain(file.name);
    expect(() => verifiedImport(output, { ...receipt, room: salt })).toThrow();
    expect(() => unpack(image.subarray(0, -512), "missing")).toThrow();
    const corrupt = Buffer.from(image);
    corrupt[corrupt.length - 512] ^= 1;
    expect(() => unpack(corrupt, "corrupt")).toThrow();
    expect(() => privateRoomInbox(requirement, room, { ...inputs, files: [{ ...file, name: "../other" }] })).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("hands B's private disk to the room byte for byte and packs only plain handed-in files", async () => {
  const { inboxDisk } = await import("./room.js");
  const salt = "e".repeat(64), room = "b".repeat(64), text = "private bytes";
  const file = { name: "input.txt", bytes: text.length, base64: Buffer.from(text).toString("base64"), sha256: hash(text) };
  const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", salt, 1, hash(""), [[file.name, file.bytes, file.sha256]]]));
  const { image } = privateRoomInbox({ version: 1, required: true, commitment }, room, { files: [file], version: 1, salt, text: "" });
  // Before this, the room repacked the files as an ordinary JOBINBOX1 disk and the guest never verified the manifest.
  expect(inboxDisk({ image })).toEqual(image);
  expect(inboxDisk({ image })!.subarray(0, 11).toString()).toBe("JOBPRIVATE1");
  expect(inboxDisk([])).toBeNull();
  expect(inboxDisk([{ name: "a.png", bytes: Buffer.from("x") }])!.subarray(0, 9).toString()).toBe("JOBINBOX1");
  expect(() => inboxDisk({ image: inboxImage([{ name: "a.png", bytes: Buffer.from("x") }]) })).toThrow(/host made/);
  expect(() => inboxDisk({ image: image.subarray(0, 700) })).toThrow(/host made/);
});
