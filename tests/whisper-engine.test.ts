import { createHash } from "node:crypto";
import { chmodSync, chownSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signing = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawnSync: signing.verify }));
import { resolvePackagedWhisperEngine } from "../src/main/whisperEngine.js";

const roots: string[] = [];
// Exercise the real staging pin so a source/target bump cannot silently leave
// the Desktop resolver expecting a different engine.
const sourcePin = JSON.parse(readFileSync(new URL("../packaging/whisper-source.json", import.meta.url), "utf8"));
beforeEach(() => signing.verify.mockReturnValue({ status: 0 }));
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture(platform: "darwin" | "linux" | "win32" = "darwin", arch: "arm64" | "x64" = "arm64") {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "agenc-whisper-engine-test-")));
  roots.push(temporary);
  const appRoot = join(temporary, "AgenC.app");
  const resourcesPath = join(appRoot, "Contents/Resources");
  const root = join(resourcesPath, "agenc-whisper");
  const executablePath = platform === "win32" ? "bin/whisper-cli.exe" : "bin/whisper-cli";
  const executable = join(root, executablePath);
  const manifestPath = join(root, "engine-manifest.json");
  const binary = Buffer.alloc(platform === "win32" ? 512 : 80);
  if (platform === "darwin") {
    binary.writeUInt32LE(0xfeedfacf, 0);
    binary.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
    binary.writeUInt32LE(2, 12);
  } else if (platform === "win32") {
    // MZ stub, PE signature at 0x80, AMD64 machine, executable image, PE32+ magic.
    binary.writeUInt16LE(0x5a4d, 0); binary.writeUInt32LE(0x80, 0x3c); binary.writeUInt32LE(0x4550, 0x80);
    binary.writeUInt16LE(0x8664, 0x84); binary.writeUInt16LE(0x22, 0x96); binary.writeUInt16LE(0x20b, 0x98);
  } else {
    binary.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
    binary.writeUInt16LE(3, 16);
    binary.writeUInt16LE(arch === "arm64" ? 183 : 62, 18);
  }
  const files = [
    { path: executablePath, data: binary, mode: 0o755 },
    { path: "licenses/whisper.cpp-LICENSE", data: Buffer.from("MIT license fixture"), mode: 0o644 },
    { path: "licenses/THIRD-PARTY-NOTICES.txt", data: Buffer.from("Third-party notice fixture"), mode: 0o644 },
  ];
  for (const file of files) {
    mkdirSync(dirname(join(root, file.path)), { recursive: true, mode: 0o755 });
    writeFileSync(join(root, file.path), file.data, { mode: file.mode });
    chmodSync(join(root, file.path), file.mode);
  }
  const manifest = {
    schemaVersion: 1, engine: "whisper.cpp", version: sourcePin.version, platform, arch,
    source: { repository: sourcePin.repository, commit: sourcePin.commit, archiveSha256: sourcePin.archiveSha256 },
    executable: executablePath, digestPhase: "pre-sign",
    files: files.map(file => ({ path: file.path, type: "file", bytes: file.data.length, sha256: createHash("sha256").update(file.data).digest("hex"), mode: file.mode })),
  };
  const save = () => {
    writeFileSync(manifestPath, JSON.stringify(manifest), { mode: 0o644 });
    chmodSync(manifestPath, 0o644);
  };
  save();
  return { resourcesPath, root, appRoot, executable, manifestPath, manifest, save,
    options: { resourcesPath, platform, arch, verifyBundleSignature: false } };
}

describe("packaged Whisper engine integrity", () => {
  it.each([["darwin", "arm64"], ["darwin", "x64"], ["linux", "x64"]] as const)("resolves the pinned %s-%s engine without searching host paths", (platform, arch) => {
    const f = fixture(platform, arch);
    expect(resolvePackagedWhisperEngine(f.options)).toEqual({ executable: f.executable, version: "1.9.2" });
    expect(signing.verify).not.toHaveBeenCalled();
  });

  it("fails closed when the bundle or manifest is missing", () => {
    const f = fixture();
    rmSync(f.manifestPath);
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow();
  });

  it.each(["executable", "notice"] as const)("detects changed %s bytes", target => {
    const f = fixture("linux", "x64");
    const path = target === "executable" ? f.executable : join(f.root, f.manifest.files[1].path);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("tampered")]));
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/integrity/);
  });

  it.each(["arch", "source", "duplicate", "missing", "traversal", "absolute", "mode", "digest"])("rejects invalid manifest %s", variant => {
    const f = fixture();
    if (variant === "arch") f.manifest.arch = "x64";
    if (variant === "source") f.manifest.source.commit = "b".repeat(40);
    if (variant === "duplicate") f.manifest.files.push(f.manifest.files[0]);
    if (variant === "missing") f.manifest.files.pop();
    if (variant === "traversal") f.manifest.files[1].path = "../outside";
    if (variant === "absolute") f.manifest.files[1].path = "/outside";
    if (variant === "mode") f.manifest.files[0].mode = 0o777;
    if (variant === "digest") f.manifest.files[0].sha256 = "not-a-digest";
    f.save();
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow();
  });

  it.each(["script", "wrong-native-arch"])("rejects a manifest-matching %s executable", kind => {
    const f = fixture();
    const bytes = readFileSync(f.executable);
    if (kind === "script") bytes.write("#!/bin/sh\n", 0);
    else bytes.writeUInt32LE(0x01000007, 4);
    writeFileSync(f.executable, bytes);
    f.manifest.files[0].sha256 = createHash("sha256").update(bytes).digest("hex"); f.save();
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/native target/);
  });

  it.each([0o644, 0o775, 0o777, 0o4755, 0o2755])("rejects unsafe/nonexecutable mode %i", mode => {
    const f = fixture();
    // macOS gives a new file the group of its parent directory. Under a temp root owned by root:wheel the
    // kernel silently drops the setgid bit for a non-member, so the checker would see 0o755 and the 0o2755
    // case would prove nothing. Handing the file to the process's own group lets every bit stick, and the
    // read-back shows the checker really sees the mode under test. The checker never looks at the group.
    chownSync(f.executable, -1, process.getegid?.() ?? -1);
    chmodSync(f.executable, mode);
    expect(statSync(f.executable).mode & 0o7777).toBe(mode);
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow();
  });

  it.each(["resources", "root", "bin", "executable", "manifest"])("rejects a symlink at %s, even when its target stays nearby", target => {
    const f = fixture();
    const path = target === "resources" ? f.resourcesPath : target === "root" ? f.root : target === "bin" ? dirname(f.executable) : target === "executable" ? f.executable : f.manifestPath;
    renameSync(path, `${path}-original`);
    symlinkSync(`${path}-original`, path);
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow();
  });

  it("rejects writable-by-others containing directories", () => {
    const f = fixture(); chmodSync(dirname(f.executable), 0o777);
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/directory/);
  });

  it.each(["executable", "manifest"])("rejects a hard-linked %s resource", target => {
    const f = fixture();
    linkSync(target === "executable" ? f.executable : f.manifestPath, join(f.root, "outside-link"));
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/safe regular file/);
  });

  it("resolves a Windows engine by digest without POSIX mode semantics", () => {
    const f = fixture("win32", "x64");
    // NTFS has no mode bits: a Windows bundle may report any permission mask.
    chmodSync(f.executable, 0o777); chmodSync(f.manifestPath, 0o666);
    expect(resolvePackagedWhisperEngine(f.options)).toEqual({ executable: f.executable, version: sourcePin.version });
    const tampered = fixture("win32", "x64");
    writeFileSync(tampered.executable, Buffer.alloc(512, 7));
    expect(() => resolvePackagedWhisperEngine(tampered.options)).toThrow(/native target/u);
    const dll = fixture("win32", "x64");
    const image = readFileSync(dll.executable); image.writeUInt16LE(0x2022, 0x96); writeFileSync(dll.executable, image);
    expect(() => resolvePackagedWhisperEngine(dll.options)).toThrow(/native target/u);
    const renamed = fixture("win32", "x64");
    renamed.manifest.executable = "bin/whisper-cli"; renamed.save();
    expect(() => resolvePackagedWhisperEngine(renamed.options)).toThrow(/schema version 1/u);
  });

  it("rejects unsupported Linux ARM64 rather than accepting an unstaged target", () => {
    const f = fixture("linux", "arm64");
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/schema/);
  });

  it("bounds manifest parsing before reading it", () => {
    const f = fixture(); writeFileSync(f.manifestPath, " ".repeat(65 * 1024));
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/too large/);
  });
});

describe("post-signing macOS verification", () => {
  it("verifies app and native signatures instead of comparing rewritten executable bytes", () => {
    const f = fixture();
    writeFileSync(f.executable, Buffer.concat([readFileSync(f.executable), Buffer.from("signature")]));
    expect(resolvePackagedWhisperEngine({ ...f.options, verifyBundleSignature: true }).executable).toBe(f.executable);
    expect(signing.verify.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ["/usr/bin/codesign", ["--verify", "--deep", "--strict", f.appRoot]],
      ["/usr/bin/codesign", ["--verify", "--strict", f.executable]],
    ]);
    expect(() => resolvePackagedWhisperEngine(f.options)).toThrow(/integrity/);
  });

  it("does not skip signatures just because resourcesPath was supplied", () => {
    const f = fixture(); const { verifyBundleSignature: _fixtureOnly, ...options } = f.options;
    resolvePackagedWhisperEngine(options);
    expect(signing.verify).toHaveBeenCalledTimes(2);
  });

  it.each([0, 1])("fails closed when signature check %i fails", index => {
    const f = fixture();
    if (index === 1) signing.verify.mockReturnValueOnce({ status: 0 });
    signing.verify.mockReturnValueOnce({ status: 1, stderr: "private diagnostic" });
    expect(() => resolvePackagedWhisperEngine({ ...f.options, verifyBundleSignature: true })).toThrow("Packaged Whisper code signature is invalid");
  });

  it("still verifies notice digests after signing", () => {
    const f = fixture(); writeFileSync(join(f.root, f.manifest.files[1].path), "different notice");
    expect(() => resolvePackagedWhisperEngine({ ...f.options, verifyBundleSignature: true })).toThrow(/integrity/);
    expect(signing.verify).not.toHaveBeenCalled();
  });
});
