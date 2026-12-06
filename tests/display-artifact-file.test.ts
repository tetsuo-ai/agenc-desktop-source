import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayArtifactFiles, displayArtifactFileName, type DisplayFilePlatform } from "../src/main/displayArtifactFile.js";

const NOW = 1_790_000_000_000;
const stamp = Math.floor(NOW / 1000).toString(16);
const artifact = (title: string, mimeType: string, text = "sample bytes") => {
  const bytes = Buffer.from(text);
  return { id: createHash("sha256").update(bytes).digest("hex"), data: bytes.toString("base64"), mimeType, title };
};
const platform = (name: NodeJS.Platform, failure?: Error): DisplayFilePlatform & { execFile: ReturnType<typeof vi.fn>; writeFile: ReturnType<typeof vi.fn> } => ({
  platform: name,
  execFile: vi.fn(async () => { if (failure) throw failure; }),
  writeFile: vi.fn(async () => { if (failure) throw failure; }),
  now: () => NOW,
});

describe("display artifact file names", () => {
  it.each([
    ["Report.pdf.exe", "application/octet-stream", "Report.pdf.bin"],
    ["Report.pdf.terminal", "application/octet-stream", "Report.pdf.bin"],
    ["notes", "text/plain", "notes.txt"],
    ["data.CSV", "text/csv", "data.csv"],
    ["meeting", "text/calendar", "meeting.ics"],
    ["Report.pdf", "application/pdf", "Report.pdf"],
    ["archive.tar.gz", "application/zip", "archive.tar.zip"],
    ["photo.exe", "image/png", "photo.png"],
    ["photo", "image/jpeg", "photo.jpg"],
    ["photo.bmp", "image/webp", "photo.webp"],
    ["loop.command", "image/gif", "loop.gif"],
    ["../../etc/passwd", "text/plain", "passwd.txt"],
    ["C:\\Users\\me\\run.bat", "text/plain", "run.txt"],
    ["a:b<c>.exe", "text/plain", "a_b_c_.txt"],
    ["run.command. ", "text/plain", "run.command.txt"],
    [".bashrc", "text/plain", "Attachment.txt"],
    ["..", "application/octet-stream", "Attachment.bin"],
  ])("names %j with MIME %s as %j", (title, mimeType, expected) => {
    expect(displayArtifactFileName(title, mimeType)).toBe(expected);
  });

  it("refuses a MIME type that is not a display format", () => {
    expect(displayArtifactFileName("page.html", "text/html")).toBeNull();
    expect(displayArtifactFileName("clip.mp4", "video/mp4")).toBeNull();
  });

  it("keeps long titles bounded", () => {
    expect(displayArtifactFileName(`${"x".repeat(200)}.txt`, "text/plain")).toBe(`${"x".repeat(100)}.txt`);
  });
});

describe("saved display artifact files", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "agenc-display-file-test-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("marks a macOS copy with the download quarantine attribute", async () => {
    const mac = platform("darwin");
    const files = new DisplayArtifactFiles(() => root, mac);
    const item = artifact("Report.pdf.terminal", "application/octet-stream");
    const path = await files.save(item);
    expect(path.endsWith(join(item.id, "Report.pdf.bin"))).toBe(true);
    expect(await readFile(path, "utf8")).toBe("sample bytes");
    expect(mac.execFile).toHaveBeenCalledExactlyOnceWith("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0081;${stamp};AgenC;`, path]);
    expect(mac.writeFile).not.toHaveBeenCalled();
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(path))).mode & 0o777).toBe(0o700);
    }
  });

  it("marks a Windows copy with a Zone.Identifier stream for the internet zone", async () => {
    const windows = platform("win32");
    const files = new DisplayArtifactFiles(() => root, windows);
    const path = await files.save(artifact("Report.pdf.exe", "application/octet-stream"));
    expect(path.endsWith("Report.pdf.bin")).toBe(true);
    expect(windows.writeFile).toHaveBeenCalledExactlyOnceWith(`${path}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
    expect(windows.execFile).not.toHaveBeenCalled();
  });

  it("writes no marker on Linux, which has no platform quarantine", async () => {
    const linux = platform("linux");
    const path = await new DisplayArtifactFiles(() => root, linux).save(artifact("notes", "text/plain"));
    expect(path.endsWith("notes.txt")).toBe(true);
    expect(linux.execFile).not.toHaveBeenCalled();
    expect(linux.writeFile).not.toHaveBeenCalled();
  });

  it.each(["darwin", "win32"] as const)("removes the copy and refuses to reveal it when %s quarantine fails", async (name) => {
    const files = new DisplayArtifactFiles(() => root, platform(name, new Error("quarantine unavailable")));
    const item = artifact("Report.pdf", "application/pdf");
    await expect(files.save(item)).rejects.toThrow("quarantine unavailable");
    const [run] = await readdir(root);
    expect(existsSync(join(root, run!, item.id, "Report.pdf"))).toBe(false);
  });

  it("refuses bytes whose digest is not the artifact id, and a MIME type it cannot name", async () => {
    const files = new DisplayArtifactFiles(() => root, platform("darwin"));
    await expect(files.save({ ...artifact("a", "text/plain"), id: "b".repeat(64) })).rejects.toThrow();
    await expect(files.save(artifact("a.html", "text/html"))).rejects.toThrow();
    await expect(files.save({ ...artifact("a", "text/plain"), id: "../escape" })).rejects.toThrow();
  });

  it("reuses one copy per artifact and name instead of writing a new one on every reveal", async () => {
    const mac = platform("darwin");
    const files = new DisplayArtifactFiles(() => root, mac);
    const item = artifact("report.csv", "text/csv");
    const first = await files.save(item);
    const written = (await stat(first)).mtimeMs;
    const [second, third] = await Promise.all([files.save(item), files.save(item)]);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect((await stat(first)).mtimeMs).toBe(written);
    expect(mac.execFile).toHaveBeenCalledTimes(1);
    const other = await files.save(artifact("other.csv", "text/csv", "other bytes"));
    expect(dirname(dirname(other))).toBe(dirname(dirname(first)));
    expect(await readdir(root)).toHaveLength(1);
    files.dispose();
    expect(existsSync(dirname(dirname(first)))).toBe(false);
  });
});
