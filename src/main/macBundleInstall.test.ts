import { writeFileSync } from "node:fs";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectMacBundle, MAC_BUNDLE_UNAVAILABLE, MAC_SYSTEM_TOOLS } from "./macBundleInstall.js";

const command = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: command }));

const metadata = { CFBundleIdentifier: "ai.tetsuo.agenc.desktop", CFBundleShortVersionString: "0.1.9", CFBundleExecutable: "AgenC" };
const roots: string[] = [];
let outputFile: string;

function plutilResult(content: string | undefined, error: Error | null = null): void {
  command.mockImplementation((_command: string, args: string[], _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    outputFile = args[args.indexOf("-o") + 1]!;
    // Reproduce the observed empty stdout. The old -o - call cannot read
    // metadata from this result; the explicit output file remains available.
    if (outputFile !== "-" && content !== undefined) writeFileSync(outputFile, content);
    callback(error, "", error?.message ?? "");
  });
}

beforeEach(() => {
  command.mockReset();
  plutilResult(JSON.stringify(metadata));
});

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("macOS bundle metadata with empty command stdout", () => {
  it.each(["Applications", "Users/owner/Applications"])("recognizes a bundle under %s", async (folder) => {
    const root = await mkdtemp(join(tmpdir(), "agenc-bundle-test-"));
    roots.push(root);
    const bundle = join(root, folder, "AgenC.app");
    await mkdir(join(bundle, "Contents", "MacOS"), { recursive: true });

    expect(await inspectMacBundle(join(bundle, "Contents", "MacOS", "AgenC"), MAC_SYSTEM_TOOLS)).toEqual({
      install: { bundle, executable: "Contents/MacOS/AgenC", identifier: metadata.CFBundleIdentifier },
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith("/usr/bin/plutil",
      ["-convert", "json", "-o", outputFile, join(bundle, "Contents", "Info.plist")],
      expect.objectContaining({ timeout: 10_000 }), expect.any(Function));
    expect(await access(dirname(outputFile)).then(() => true, () => false)).toBe(false);
  });

  it("reads all three fields for staged update verification", async () => {
    expect(await MAC_SYSTEM_TOOLS.readInfo("/tmp/Staged AgenC.app")).toEqual({
      identifier: metadata.CFBundleIdentifier, version: "0.1.9", executable: "AgenC",
    });
  });

  it.each([
    ["invalid JSON", "{"],
    ["missing identifier", JSON.stringify({ ...metadata, CFBundleIdentifier: undefined })],
    ["empty executable", JSON.stringify({ ...metadata, CFBundleExecutable: " " })],
    ["non-string version", JSON.stringify({ ...metadata, CFBundleShortVersionString: 19 })],
    ["missing output file", undefined],
  ])("rejects %s and removes temporary output", async (_label, content) => {
    plutilResult(content);
    await expect(MAC_SYSTEM_TOOLS.readInfo("/tmp/AgenC.app")).rejects.toThrow();
    expect(await access(dirname(outputFile)).then(() => true, () => false)).toBe(false);
  });

  it.each([
    Object.assign(new Error("invalid plist"), { code: 1 }),
    Object.assign(new Error("spawn failed"), { code: "ENOENT" }),
    Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" }),
  ])("rejects command failure without trusting its output: $message", async error => {
    plutilResult(JSON.stringify(metadata), error);
    await expect(MAC_SYSTEM_TOOLS.readInfo("/tmp/AgenC.app")).rejects.toThrow(error.message);
    expect(await access(dirname(outputFile)).then(() => true, () => false)).toBe(false);
  });

  it("does not call a real bundle a non-bundle when its metadata cannot be read", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-bundle-test-"));
    roots.push(root);
    const bundle = join(root, "AgenC.app");
    await mkdir(bundle);
    plutilResult("{}");
    expect(await inspectMacBundle(join(bundle, "Contents", "MacOS", "AgenC"), MAC_SYSTEM_TOOLS)).toEqual({
      reason: MAC_BUNDLE_UNAVAILABLE.inspectionFailed,
      detail: "unreadable Info.plist: Info.plist has no valid CFBundleIdentifier",
    });
  });

  it.each(["/usr/local/bin/agenc", "/tmp/AgenC/Contents/MacOS/AgenC"])("keeps the non-bundle fallback for %s", async executable => {
    expect(await inspectMacBundle(executable, MAC_SYSTEM_TOOLS)).toMatchObject({ reason: MAC_BUNDLE_UNAVAILABLE.notBundle });
    expect(command).not.toHaveBeenCalled();
  });
});
