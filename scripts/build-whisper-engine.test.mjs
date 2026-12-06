import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { cmakeArguments, createWhisperNotices, parseSourceArchive, requireNativeTarget } from "./build-whisper-engine.mjs";
import { sha256, WHISPER_SOURCE } from "./stage-whisper-engine.mjs";

const prefix = `whisper.cpp-${WHISPER_SOURCE.commit}/`;
function archive(extra = [], { truncate = false } = {}) {
  const chunks = [];
  for (const entry of [{ path: `${prefix}CMakeLists.txt`, data: "cmake_minimum_required(VERSION 3.14)" }, { path: `${prefix}LICENSE`, data: "Fixture license" }, ...extra]) {
    const header = Buffer.alloc(512), data = Buffer.from(entry.data ?? "");
    header.write(entry.path, 0, 100, "utf8");
    header.write(`${(entry.mode ?? 0o664).toString(8).padStart(7, "0")}\0`, 100);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.fill(32, 148, 156); header.write(entry.type ?? "0", 156); header.write("ustar\0", 257);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  if (!truncate) chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}
const parse = bytes => parseSourceArchive(bytes, { expectedSha256: sha256(bytes) });

test("native-only target gates do not quietly cross compile", () => {
  assert.equal(requireNativeTarget("darwin", "arm64", "darwin", "arm64"), "darwin-arm64");
  assert.equal(requireNativeTarget("darwin", "x64", "darwin", "x64"), "darwin-x64");
  assert.equal(requireNativeTarget("linux", "x64", "linux", "x64"), "linux-x64");
  // Windows is the one cross-built target: mingw-w64 on linux-x64, nowhere else.
  assert.equal(requireNativeTarget("win32", "x64", "linux", "x64"), "win32-x64");
  for (const tuple of [["darwin", "x64", "darwin", "arm64"], ["linux", "x64", "darwin", "x64"], ["win32", "x64", "win32", "x64"], ["win32", "x64", "darwin", "arm64"], ["win32", "x64", "linux", "arm64"]]) assert.throws(() => requireNativeTarget(...tuple));
});
test("build configuration statically includes libraries and embeds Metal without external services", () => {
  const darwin = cmakeArguments({ platform: "darwin", arch: "arm64", sourceDirectory: "/private/source", buildDirectory: "/private/build", sdkPath: "/Applications/Xcode SDK" });
  for (const arg of ["-DBUILD_SHARED_LIBS=OFF", "-DGGML_BACKEND_DL=OFF", "-DWHISPER_USE_SYSTEM_GGML=OFF", "-DWHISPER_CURL=OFF", "-DGGML_RPC=OFF", "-DGGML_CCACHE=OFF", "-DGGML_METAL_EMBED_LIBRARY=ON", "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", "-DCMAKE_SKIP_RPATH=ON", "-DCMAKE_OSX_ARCHITECTURES=arm64"]) assert.ok(darwin.includes(arg), arg);
  assert.ok(darwin.includes("-DCMAKE_OSX_SYSROOT=/Applications/Xcode SDK"));
  const linux = cmakeArguments({ platform: "linux", arch: "x64", sourceDirectory: "/source", buildDirectory: "/build" });
  const windows = cmakeArguments({ platform: "win32", arch: "x64", sourceDirectory: "/source", buildDirectory: "/build" });
  for (const flag of ["-DCMAKE_SYSTEM_NAME=Windows", "-DCMAKE_C_COMPILER=/usr/bin/x86_64-w64-mingw32-gcc", "-DCMAKE_CXX_COMPILER=/usr/bin/x86_64-w64-mingw32-g++",
    "-DCMAKE_EXE_LINKER_FLAGS=-static -static-libgcc -static-libstdc++", "-DCMAKE_C_FLAGS=-D_WIN32_WINNT=0x0601", "-DCMAKE_CXX_FLAGS=-D_WIN32_WINNT=0x0601",
    "-DBUILD_SHARED_LIBS=OFF", "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", "-DGGML_METAL=OFF"]) assert.ok(windows.includes(flag), flag);
  assert.ok(linux.includes("-DGGML_METAL=OFF")); assert.ok(!linux.some(arg => /static-libstdc\+\+|static-libgcc/u.test(arg)));
  assert.throws(() => cmakeArguments({ platform: "darwin", arch: "arm64", sourceDirectory: "/source", buildDirectory: "/build" }));
});
test("archive hash is checked before decompression", () => assert.throws(() => parseSourceArchive(Buffer.from("not the source")), /checksum/u));
test("bounded regular USTAR source parses without preserving archive write bits", () => {
  const entries = parse(archive([{ path: `${prefix}src/`, type: "5" }, { path: `${prefix}src/main.cpp`, data: "source" }]));
  assert.deepEqual(entries.map(entry => [entry.path, entry.type]), [["CMakeLists.txt", "file"], ["LICENSE", "file"], ["src", "directory"], ["src/main.cpp", "file"]]);
});
for (const [name, entry] of [
  ["parent traversal", { path: `${prefix}../escape` }],
  ["absolute path", { path: "/tmp/escape" }],
  ["backslash traversal", { path: `${prefix}a\\..\\escape` }],
  ["duplicate", { path: `${prefix}LICENSE` }],
  ["symlink", { path: `${prefix}linked`, type: "2" }],
  ["hardlink", { path: `${prefix}linked`, type: "1" }],
  ["device", { path: `${prefix}device`, type: "3" }],
  ["fifo", { path: `${prefix}fifo`, type: "6" }],
  ["PAX path override", { path: `${prefix}extended`, type: "x", data: "20 path=../../escape\n" }],
  ["privileged mode", { path: `${prefix}setuid`, mode: 0o4755 }],
]) test(`archive rejects ${name} before extraction`, () => assert.throws(() => parse(archive([entry]))));
test("archive rejects missing end markers and corrupt headers", () => {
  assert.throws(() => parse(archive([], { truncate: true })), /termination/u);
  const bytes = archive(); bytes[10] ^= 1; assert.throws(() => parse(bytes));
});
test("notices preserve full upstream utility and separately downloaded model licenses", t => {
  const root = mkdtempSync(join(tmpdir(), "agenc-whisper-notices-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true })); mkdirSync(join(root, "examples"));
  writeFileSync(join(root, "examples/miniaudio.h"), "/* This software is available as a choice of the following licenses.\nFixture miniaudio full license. */");
  writeFileSync(join(root, "examples/stb_vorbis.c"), "/* This software is available under 2 licenses -- choose whichever you prefer.\nFixture stb full license. */");
  const notice = createWhisperNotices(root);
  const modelLicense = readFileSync(new URL("../packaging/licenses/whisper-model-LICENSE", import.meta.url), "utf8");
  assert.ok(notice.includes(modelLicense.trim())); assert.match(notice, /Copyright \(c\) 2022 OpenAI/u);
  assert.match(notice, /No speech-recognition model weights are included/u);
  assert.match(notice, /downloaded only when requested/u);
  assert.match(notice, /Fixture miniaudio full license/u); assert.match(notice, /Fixture stb full license/u);
});
