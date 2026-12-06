import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectEngineBinary, sha256, stageWhisperEngine, validateEngineManifest, validateTarget, WHISPER_EXECUTABLE, WHISPER_FILES, WHISPER_MANIFEST, WHISPER_SOURCE, whisperExecutable, whisperFiles } from "./stage-whisper-engine.mjs";
import { WHISPER_DIRECTORY } from "./stage-whisper-engine.mjs";
import { buildWhisperEngine } from "./build-whisper-engine.mjs";

function macho(arch = "arm64", dependency) {
  const name = dependency ? Buffer.from(`${dependency}\0`) : null;
  const length = name ? Math.ceil((24 + name.length) / 8) * 8 : 32;
  const bytes = Buffer.alloc(32 + length);
  bytes.writeUInt32LE(0xfeedfacf, 0); bytes.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  bytes.writeUInt32LE(2, 12); bytes.writeUInt32LE(1, 16); bytes.writeUInt32LE(length, 20);
  bytes.writeUInt32LE(name ? 0xc : 0x19, 32); bytes.writeUInt32LE(length, 36);
  if (name) { bytes.writeUInt32LE(24, 40); name.copy(bytes, 56); }
  return bytes;
}
function elf(dependency = "libstdc++.so.6", tag = 1) {
  const bytes = Buffer.alloc(768);
  Buffer.from("7f454c460201", "hex").copy(bytes); bytes.writeUInt16LE(3, 16); bytes.writeUInt16LE(62, 18);
  bytes.writeBigUInt64LE(64n, 32); bytes.writeUInt16LE(56, 54); bytes.writeUInt16LE(3, 56);
  for (const [index, type, start, size] of [[0, 1, 0, 768], [1, 2, 320, 64], [2, 3, 256, 28]]) {
    const offset = 64 + index * 56; bytes.writeUInt32LE(type, offset);
    bytes.writeBigUInt64LE(BigInt(start), offset + 8); bytes.writeBigUInt64LE(BigInt(0x400000 + start), offset + 16); bytes.writeBigUInt64LE(BigInt(size), offset + 32);
  }
  bytes.write("/lib64/ld-linux-x86-64.so.2\0", 256);
  for (const [index, type, value] of [[0, tag, 0], [1, 5, 0x400000 + 448], [2, 10, 128]]) {
    bytes.writeBigUInt64LE(BigInt(type), 320 + index * 16); bytes.writeBigUInt64LE(BigInt(value), 328 + index * 16);
  }
  bytes.write(`${dependency}\0`, 448); return bytes;
}
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-whisper-stage-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts"), resources = join(root, "resources"), source = join(artifacts, "darwin-arm64");
  mkdirSync(source, { recursive: true, mode: 0o755 }); mkdirSync(resources, { mode: 0o755 }); mkdirSync(join(source, "bin"), { mode: 0o755 }); mkdirSync(join(source, "licenses"), { mode: 0o755 });
  const files = WHISPER_FILES.map(path => {
    const content = path === WHISPER_EXECUTABLE ? macho() : Buffer.from("Fixture license notice\n"), mode = path === WHISPER_EXECUTABLE ? 0o755 : 0o644;
    writeFileSync(join(source, path), content, { mode }); chmodSync(join(source, path), mode);
    return { path, type: "file", bytes: content.length, sha256: sha256(content), mode };
  });
  const manifest = { schemaVersion: 1, engine: "whisper.cpp", version: WHISPER_SOURCE.version, source: { repository: WHISPER_SOURCE.repository, commit: WHISPER_SOURCE.commit, archiveSha256: WHISPER_SOURCE.archiveSha256 }, platform: "darwin", arch: "arm64", executable: WHISPER_EXECUTABLE, digestPhase: "pre-sign", files };
  const save = () => {
    const path = join(source, WHISPER_MANIFEST);
    writeFileSync(path, JSON.stringify(manifest), { mode: 0o644 });
    chmodSync(path, 0o644);
  }; save();
  return { root, artifacts, resources, source, manifest, save, stage: () => stageWhisperEngine({ artifactsDirectory: artifacts, resourcesDirectory: resources, platform: "darwin", arch: "arm64" }) };
}

test("stages exactly the reviewed native binary and notices without model weights", async t => {
  const f = fixture(t), result = await f.stage();
  assert.equal(result.destination, join(f.resources, "agenc-whisper"));
  assert.equal(result.executablePath, join(result.destination, "bin/whisper-cli"));
  assert.deepEqual(readdirSync(result.destination).sort(), ["bin", WHISPER_MANIFEST, "licenses"].sort());
  assert.deepEqual(readFileSync(result.executablePath), macho());
  assert.deepEqual(result.manifest, f.manifest);
  assert.deepEqual(readdirSync(f.resources), ["agenc-whisper"]);
  await assert.rejects(f.stage(), /existing destination/u);
});
test("target support is a closed allowlist", () => {
  for (const [platform, arch] of [["darwin", "arm64"], ["darwin", "x64"], ["linux", "x64"], ["win32", "x64"]]) assert.equal(validateTarget(platform, arch), `${platform}-${arch}`);
  for (const [platform, arch] of [["darwin", "universal"], ["linux", "arm64"], ["win32", "arm64"], ["win32", "ia32"], ["../darwin", "arm64"]]) assert.throws(() => validateTarget(platform, arch));
  assert.equal(whisperExecutable("win32"), "bin/whisper-cli.exe"); assert.equal(whisperExecutable("linux"), "bin/whisper-cli");
  assert.deepEqual(whisperFiles("win32"), ["bin/whisper-cli.exe", "licenses/whisper.cpp-LICENSE", "licenses/THIRD-PARTY-NOTICES.txt"]);
});
for (const [label, mutate] of [
  ["source commit drift", m => { m.source.commit = "a".repeat(40); }],
  ["archive digest drift", m => { m.source.archiveSha256 = "a".repeat(64); }],
  ["wrong architecture", m => { m.arch = "x64"; }],
  ["arbitrary executable path", m => { m.executable = "../whisper-cli"; }],
  ["duplicate file", m => { m.files[1] = m.files[0]; }],
  ["missing notice", m => { m.files.pop(); }],
  ["extra model", m => { m.files.push({ ...m.files[0], path: "models/base.bin" }); }],
  ["symlink metadata", m => { m.files[0].type = "symlink"; }],
  ["oversized file", m => { m.files[0].bytes = 70_000_000; }],
  ["privileged mode", m => { m.files[0].mode = 0o4755; }],
  ["non-executable mode", m => { m.files[0].mode = 0o644; }],
]) test(`rejects ${label} before publishing`, async t => {
  const f = fixture(t); mutate(f.manifest); f.save();
  assert.throws(() => validateEngineManifest(f.manifest, "darwin", "arm64"));
  await assert.rejects(f.stage()); assert.deepEqual(readdirSync(f.resources), []);
});
for (const [label, mutate] of [
  ["binary tampering", f => writeFileSync(join(f.source, WHISPER_EXECUTABLE), Buffer.alloc(64, 1))],
  ["writable binary", f => chmodSync(join(f.source, WHISPER_EXECUTABLE), 0o777)],
  ["shared writable artifact root", f => chmodSync(f.artifacts, 0o775)],
  ["extra file", f => writeFileSync(join(f.source, "secret.txt"), "not an artifact")],
  ["file symlink", f => { rmSync(join(f.source, WHISPER_EXECUTABLE)); symlinkSync(join(f.root, "outside"), join(f.source, WHISPER_EXECUTABLE)); }],
  ["hardlinked binary", f => linkSync(join(f.source, WHISPER_EXECUTABLE), join(f.root, "other-link"))],
  ["directory symlink", f => { rmSync(join(f.source, "licenses"), { recursive: true }); symlinkSync(f.root, join(f.source, "licenses")); }],
]) test(`rejects ${label} without staging side effects`, async t => {
  const f = fixture(t); mutate(f); await assert.rejects(f.stage()); assert.deepEqual(readdirSync(f.resources), []);
});
test("resources symlink is refused without writing to its target", async t => {
  const f = fixture(t), alias = join(f.root, "alias"); symlinkSync(f.resources, alias);
  await assert.rejects(stageWhisperEngine({ artifactsDirectory: f.artifacts, resourcesDirectory: alias, platform: "darwin", arch: "arm64" }));
  assert.deepEqual(readdirSync(f.resources), []);
});
test("dangling final destination is not replaced", async t => {
  const f = fixture(t); symlinkSync(join(f.root, "absent"), join(f.resources, "agenc-whisper"));
  await assert.rejects(f.stage()); assert.equal(existsSync(join(f.root, "absent")), false);
});
test("Mach-O checks architecture, command bounds, and absolute OS library names", () => {
  assert.deepEqual(inspectEngineBinary(macho("arm64", "/usr/lib/libc++.1.dylib"), "darwin", "arm64").dependencies, ["/usr/lib/libc++.1.dylib"]);
  assert.throws(() => inspectEngineBinary(macho("x64"), "darwin", "arm64"));
  for (const name of ["@rpath/libwhisper.dylib", "/opt/homebrew/lib/libggml.dylib", "/usr/local/lib/libggml.dylib", "/usr/lib/../../private/libfake.dylib"]) assert.throws(() => inspectEngineBinary(macho("arm64", name), "darwin", "arm64"), /non-system/u);
  const invalid = macho(); invalid.writeUInt32LE(4096, 36); assert.throws(() => inspectEngineBinary(invalid, "darwin", "arm64"));
  const rpath = macho(); rpath.writeUInt32LE(0x8000001c, 32); assert.throws(() => inspectEngineBinary(rpath, "darwin", "arm64"), /search paths/u);
});
test("reuse validates every existing artifact without building or overwriting", async t => {
  if (process.platform !== "darwin" || process.arch !== "arm64") return t.skip("native fixture target is darwin-arm64");
  const f = fixture(t);
  const result = await buildWhisperEngine({ artifactsDirectory: f.artifacts, platform: "darwin", arch: "arm64", reuse: true });
  assert.equal(result.reused, true); assert.equal(result.destination, f.source);
  writeFileSync(join(f.source, "licenses/whisper.cpp-LICENSE"), "tampered");
  await assert.rejects(buildWhisperEngine({ artifactsDirectory: f.artifacts, platform: "darwin", arch: "arm64", reuse: true }), /mismatch/u);
  assert.equal(readFileSync(join(f.source, "licenses/whisper.cpp-LICENSE"), "utf8"), "tampered");
});
/** Minimal PE32+ x64 image: one section holding an import table that names `imports`. */
function pe(imports = ["KERNEL32.dll", "msvcrt.dll"], { machine = 0x8664, characteristics = 0x22, magic = 0x20b } = {}) {
  const bytes = Buffer.alloc(4096);
  bytes.writeUInt16LE(0x5a4d, 0); bytes.writeUInt32LE(0x80, 0x3c);
  const pe = 0x80; bytes.writeUInt32LE(0x4550, pe); bytes.writeUInt16LE(machine, pe + 4); bytes.writeUInt16LE(1, pe + 6);
  bytes.writeUInt16LE(240, pe + 20); bytes.writeUInt16LE(characteristics, pe + 22);
  const optional = pe + 24; bytes.writeUInt16LE(magic, optional); bytes.writeUInt32LE(16, optional + 108);
  const section = optional + 240, virtualAddress = 0x1000, rawPointer = 0x400, rawSize = 0xc00;
  Buffer.from(".idata").copy(bytes, section); bytes.writeUInt32LE(rawSize, section + 8); bytes.writeUInt32LE(virtualAddress, section + 12);
  bytes.writeUInt32LE(rawSize, section + 16); bytes.writeUInt32LE(rawPointer, section + 20);
  const descriptors = rawPointer, names = rawPointer + 20 * (imports.length + 1);
  let cursor = names;
  imports.forEach((name, index) => {
    bytes.writeUInt32LE(virtualAddress + (cursor - rawPointer), descriptors + index * 20 + 12);
    bytes.write(`${name}\0`, cursor, "latin1"); cursor += name.length + 1;
  });
  bytes.writeUInt32LE(virtualAddress, optional + 120); bytes.writeUInt32LE(20 * (imports.length + 1), optional + 124);
  return bytes;
}

test("PE checks x64 image type, executable flags and only Windows system imports", () => {
  assert.deepEqual(inspectEngineBinary(pe(), "win32", "x64").dependencies, ["KERNEL32.dll", "msvcrt.dll"]);
  assert.deepEqual(inspectEngineBinary(pe(["ADVAPI32.dll", "SHELL32.dll", "KERNEL32.dll"]), "win32", "x64").dependencies.length, 3);
  for (const name of ["libstdc++-6.dll", "libwinpthread-1.dll", "VCRUNTIME140.dll", "MSVCP140.dll", "libgomp-1.dll", "whisper.dll"]) {
    assert.throws(() => inspectEngineBinary(pe([name, "KERNEL32.dll"]), "win32", "x64"), /non-system/u);
  }
  assert.throws(() => inspectEngineBinary(pe(["KERNEL32.dll"], { machine: 0x14c }), "win32", "x64"), /x64/u);
  assert.throws(() => inspectEngineBinary(pe(["KERNEL32.dll"], { characteristics: 0x2022 }), "win32", "x64"), /executable image/u);
  assert.throws(() => inspectEngineBinary(pe(["KERNEL32.dll"], { magic: 0x10b }), "win32", "x64"), /PE32\+/u);
  assert.throws(() => inspectEngineBinary(pe([]), "win32", "x64"), /import table/u);
  assert.throws(() => inspectEngineBinary(macho(), "win32", "x64"), /Windows executable/u);
  assert.throws(() => inspectEngineBinary(elf(), "win32", "x64"), /Windows executable/u);
});

test("stages a Windows artifact with the .exe layout and rejects a bare-name manifest", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-whisper-stage-win-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts"), resources = join(root, "resources"), source = join(artifacts, "win32-x64");
  for (const directory of [source, resources, join(source, "bin"), join(source, "licenses")]) mkdirSync(directory, { recursive: true, mode: 0o755 });
  const files = whisperFiles("win32").map(path => {
    const content = path === "bin/whisper-cli.exe" ? pe() : Buffer.from("Fixture license notice\n"), mode = path === "bin/whisper-cli.exe" ? 0o755 : 0o644;
    writeFileSync(join(source, path), content, { mode }); chmodSync(join(source, path), mode);
    return { path, type: "file", bytes: content.length, sha256: sha256(content), mode };
  });
  const manifest = { schemaVersion: 1, engine: "whisper.cpp", version: WHISPER_SOURCE.version, source: { repository: WHISPER_SOURCE.repository, commit: WHISPER_SOURCE.commit, archiveSha256: WHISPER_SOURCE.archiveSha256 }, platform: "win32", arch: "x64", executable: "bin/whisper-cli.exe", digestPhase: "pre-sign", files };
  writeFileSync(join(source, WHISPER_MANIFEST), JSON.stringify(manifest), { mode: 0o644 }); chmodSync(join(source, WHISPER_MANIFEST), 0o644);
  assert.deepEqual(validateEngineManifest(manifest, "win32", "x64"), manifest);
  const staged = await stageWhisperEngine({ artifactsDirectory: artifacts, resourcesDirectory: resources, platform: "win32", arch: "x64" });
  assert.equal(staged.executablePath, join(resources, WHISPER_DIRECTORY, "bin/whisper-cli.exe"));
  assert.deepEqual(readdirSync(join(resources, WHISPER_DIRECTORY, "bin")), ["whisper-cli.exe"]);
  assert.throws(() => validateEngineManifest({ ...manifest, executable: "bin/whisper-cli" }, "win32", "x64"));
  assert.throws(() => validateEngineManifest(manifest, "linux", "x64"));
});

test("ELF checks target, interpreter, string bounds and only system runtime dependencies", () => {
  for (const name of ["libc.so.6", "libm.so.6", "libstdc++.so.6", "libgcc_s.so.1"]) assert.deepEqual(inspectEngineBinary(elf(name), "linux", "x64").dependencies, [name]);
  for (const name of ["libwhisper.so.1", "libggml.so", "/tmp/libc.so.6"]) assert.throws(() => inspectEngineBinary(elf(name), "linux", "x64"), /non-system/u);
  for (const tag of [15, 29]) assert.throws(() => inspectEngineBinary(elf("/tmp", tag), "linux", "x64"), /search paths/u);
  const otherCpu = elf(); otherCpu.writeUInt16LE(183, 18); assert.throws(() => inspectEngineBinary(otherCpu, "linux", "x64"));
  const interpreter = elf(); interpreter.write("/tmp/ld.so\0", 256); assert.throws(() => inspectEngineBinary(interpreter, "linux", "x64"), /interpreter/u);
  const invalid = elf(); invalid.writeBigUInt64LE(9999999n, 32); assert.throws(() => inspectEngineBinary(invalid, "linux", "x64"), /headers/u);
});
