import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readApprovedAudioFile } from "../src/main/audio-recording.js";
import { readApprovedImageDataUrl } from "../src/main/prompt-attachments.js";
import { readOwnFile } from "../src/main/market/paidModelChoice.js";
import { closeNativeMarketSessions, nativeMarketConfig } from "../src/main/outsideAgents/nativeMarket.js";
import { isMarketJobRoom } from "../src/main/market/marketRooms.js";
import { writePrivate } from "../src/main/market/marketSecrets.js";

// Exercise the Windows fallback on Linux with actual files and links.
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, constants: { ...fs.constants, O_NOFOLLOW: undefined } };
});

it.each(["audio", "image", "choice"])("refuses a link even to the approved %s file without O_NOFOLLOW", async kind => {
  const folder = mkdtempSync(join(tmpdir(), "Jörg A-"));
  try {
    const file = join(folder, "file.png");
    writeFileSync(file, "sample");
    const approved = statSync(file);
    const alias = join(folder, "linked.png");
    symlinkSync(file, alias);
    if (kind === "choice") {
      expect(readOwnFile(file)).toBe("sample");
      expect(readOwnFile(alias)).toBeNull();
    } else {
      const read = (path: string) => kind === "audio" ? readApprovedAudioFile(path, approved) : readApprovedImageDataUrl(path, approved);
      await expect(read(file)).resolves.toBeTruthy();
      await expect(read(alias)).rejects.toThrow();
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});


function bind(profile: string, session: string, revoke: () => void) {
  const server = { marketOnlyBinding: () => ({ socketPath: "\\\\.\\pipe\\fixture", token: "fixture", revoke }) };
  return nativeMarketConfig(server as Parameters<typeof nativeMarketConfig>[0], {} as Parameters<typeof nativeMarketConfig>[1],
    session, "C:\\work", profile, "node.exe", "bridge.mjs");
}

it("keeps the Windows Market binding in the private profile, refusing a junction", () => {
  const profile = mkdtempSync(join(tmpdir(), "profile-"));
  const other = mkdtempSync(join(tmpdir(), "other-"));
  try {
    symlinkSync(other, join(profile, "native-market"), "junction");
    expect(() => bind(profile, "one", vi.fn())).toThrow();
    expect(readdirSync(other)).toEqual([]);
  } finally {
    closeNativeMarketSessions();
    rmSync(profile, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

it("revokes all Windows chat bindings when the first file cannot be removed", () => {
  const profile = mkdtempSync(join(tmpdir(), "profile-"));
  const revoke = vi.fn();
  const folder = join(profile, "native-market");
  let blocked = "";
  try {
    bind(profile, "one", revoke);
    blocked = join(folder, readdirSync(folder)[0]!);
    rmSync(blocked);
    mkdirSync(blocked);
    bind(profile, "two", revoke);
    expect(() => closeNativeMarketSessions()).not.toThrow();
    expect(revoke).toHaveBeenCalledTimes(2);
  } finally {
    if (blocked) rmSync(blocked, { recursive: true, force: true });
    closeNativeMarketSessions();
    rmSync(profile, { recursive: true, force: true });
  }
});

it("recognizes job folders under other Windows drive spellings without hiding neighboring chats", () => {
  const profile = "C:\\Users\\Jörg A\\AgenC";
  for (const root of ["c:/users/jörg a/agenc", "\\\\?\\C:\\Users\\Jörg A\\AgenC"]) {
    expect(isMarketJobRoom(root + "/MARKET-JOBS/agent", profile, "win32")).toBe(true);
    expect(isMarketJobRoom(root + "/market-jobs-mine", profile, "win32")).toBe(false);
  }
  expect(isMarketJobRoom("/home/me/MARKET-JOBS", "/home/me", "linux")).toBe(false);
});

it("lets Windows retry a private save after the destination becomes available", () => {
  const profile = mkdtempSync(join(tmpdir(), "profile-"));
  const file = join(profile, "saved");
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    mkdirSync(file);
    expect(() => writePrivate(file, "first")).toThrow();
    rmSync(file, { recursive: true });
    writePrivate(file, "next");
    expect(readdirSync(profile)).toEqual(["saved"]);
  } finally {
    Object.defineProperty(process, "platform", original);
    rmSync(profile, { recursive: true, force: true });
  }
});
