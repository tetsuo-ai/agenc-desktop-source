#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { parseArgs } from "node:util";
import { checkedDirectory, inspectEngineBinary, readPlainFile, sha256, validateTarget, verifyWhisperArtifact, whisperExecutable, whisperFiles, WHISPER_MANIFEST, WHISPER_SOURCE } from "./stage-whisper-engine.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const MAX_SOURCE_ARCHIVE_BYTES = 40 * 1024 * 1024;
export const MAX_SOURCE_BYTES = 128 * 1024 * 1024;
const MAX_SOURCE_FILES = 10_000;

export function requireNativeTarget(platform, arch, hostPlatform = process.platform, hostArch = process.arch) {
  const target = validateTarget(platform, arch);
  // Windows has no supported native build host yet: the x64 engine is
  // cross-compiled on linux-x64 with mingw-w64 and linked statically.
  if (platform === "win32") {
    if (hostPlatform !== "linux" || hostArch !== "x64") throw new Error(`Build ${target} on linux-x64 with the mingw-w64 cross toolchain`);
    return target;
  }
  // Native hosts only: no hidden Rosetta, cross compiler, or inherited toolchain.
  if (platform !== hostPlatform || arch !== hostArch) throw new Error(`Build ${target} on its native OS and architecture`);
  return target;
}

function tarString(bytes) { const end = bytes.indexOf(0); return bytes.subarray(0, end < 0 ? bytes.length : end).toString("utf8"); }
function tarNumber(bytes) {
  const value = tarString(bytes).trim();
  if (!/^[0-7]+$/u.test(value)) throw new Error("Unsupported tar numeric encoding");
  const number = Number.parseInt(value, 8);
  if (!Number.isSafeInteger(number)) throw new Error("Tar numeric overflow");
  return number;
}

/** Strict USTAR parser: no links, PAX path overrides, devices, traversal or special modes. */
export function parseSourceArchive(archive, { expectedSha256 = WHISPER_SOURCE.archiveSha256, commit = WHISPER_SOURCE.commit } = {}) {
  if (!Buffer.isBuffer(archive) || archive.length < 1 || archive.length > MAX_SOURCE_ARCHIVE_BYTES || sha256(archive) !== expectedSha256) throw new Error("Whisper source archive checksum or size mismatch");
  const tar = gunzipSync(archive, { maxOutputLength: MAX_SOURCE_BYTES });
  const prefix = `whisper.cpp-${commit}/`, entries = [], names = new Set();
  let offset = 0, ended = false;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) { ended = true; break; }
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += i >= 148 && i < 156 ? 32 : header[i];
    if (tarNumber(header.subarray(148, 156)) !== checksum) throw new Error("Invalid tar header checksum");
    const base = tarString(header.subarray(0, 100)), extension = tarString(header.subarray(345, 500));
    const name = extension ? `${extension}/${base}` : base;
    const size = tarNumber(header.subarray(124, 136)), type = String.fromCharCode(header[156]);
    const mode = tarNumber(header.subarray(100, 108));
    // Archive permissions are never restored: all extracted files are 0600 and
    // directories 0700. GitHub uses group-write bits; privileged bits are refused.
    if (mode & 0o7000 || size > MAX_SOURCE_BYTES || offset + 512 + Math.ceil(size / 512) * 512 > tar.length) throw new Error("Unsafe tar mode or truncated file");
    const data = tar.subarray(offset + 512, offset + 512 + size);
    // GitHub's fixed archive includes exactly this global comment, no path changes.
    if (type === "g" && offset === 0 && name === "pax_global_header" && data.toString("utf8") === `52 comment=${commit}\n`) {
      offset += 512 + Math.ceil(size / 512) * 512; continue;
    }
    if (!["0", "5"].includes(type) || !name.startsWith(prefix) || name.includes("\\") || /[\x00-\x1f\x7f]/u.test(name)) throw new Error("Unsafe tar entry type or path");
    const relative = name.slice(prefix.length).replace(/\/$/u, "");
    if (!relative) { if (type !== "5" || size) throw new Error("Invalid source root"); }
    else {
      if (relative.split("/").some(part => !part || part === "." || part === "..") || names.has(relative) || (type === "5" && size)) throw new Error("Unsafe or duplicate tar path");
      names.add(relative);
      entries.push({ path: relative, type: type === "5" ? "directory" : "file", data });
      if (entries.length > MAX_SOURCE_FILES) throw new Error("Too many source entries");
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (!ended || tar.length - offset < 1024 || tar.subarray(offset).some(byte => byte !== 0)) throw new Error("Invalid tar termination");
  if (!names.has("CMakeLists.txt") || !names.has("LICENSE")) throw new Error("Incomplete Whisper source archive");
  return entries;
}

export function cmakeArguments({ platform, arch, sourceDirectory, buildDirectory, sdkPath }) {
  validateTarget(platform, arch);
  const args = ["-S", sourceDirectory, "-B", buildDirectory, "-G", "Unix Makefiles",
    "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_SKIP_RPATH=ON", "-DBUILD_SHARED_LIBS=OFF",
    "-DWHISPER_USE_SYSTEM_GGML=OFF", "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_BUILD_SERVER=OFF",
    "-DWHISPER_BUILD_EXAMPLES=ON", "-DWHISPER_CURL=OFF", "-DWHISPER_SDL2=OFF",
    "-DWHISPER_COMMON_FFMPEG=OFF", "-DWHISPER_COREML=OFF", "-DWHISPER_OPENVINO=OFF",
    "-DGGML_BACKEND_DL=OFF", "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", "-DGGML_CCACHE=OFF",
    "-DGGML_BLAS=OFF", "-DGGML_CUDA=OFF", "-DGGML_VULKAN=OFF", "-DGGML_RPC=OFF",
    "-DGGML_CPU_KLEIDIAI=OFF", "-DGGML_BUILD_TESTS=OFF", "-DGGML_BUILD_EXAMPLES=OFF",
    // Baseline x86-64, never the build machine's optional ISA extensions.
    ...["SSE42", "AVX", "AVX2", "AVX_VNNI", "BMI2", "FMA", "F16C", "AVX512"].map(option => `-DGGML_${option}=OFF`),
    `-DGGML_METAL=${platform === "darwin" ? "ON" : "OFF"}`,
    `-DGGML_ACCELERATE=${platform === "darwin" ? "ON" : "OFF"}`,
  ];
  if (platform === "win32") {
    // mingw-w64 from the Linux distribution; everything static so the engine
    // depends only on Windows system libraries (no libstdc++, winpthread or MSVC runtime).
    args.push("-DCMAKE_SYSTEM_NAME=Windows", "-DCMAKE_SYSTEM_PROCESSOR=AMD64",
      "-DCMAKE_C_COMPILER=/usr/bin/x86_64-w64-mingw32-gcc", "-DCMAKE_CXX_COMPILER=/usr/bin/x86_64-w64-mingw32-g++",
      "-DCMAKE_RC_COMPILER=/usr/bin/x86_64-w64-mingw32-windres", "-DCMAKE_FIND_ROOT_PATH=/usr/x86_64-w64-mingw32",
      "-DCMAKE_FIND_ROOT_PATH_MODE_PROGRAM=NEVER", "-DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=ONLY", "-DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=ONLY",
      "-DCMAKE_EXE_LINKER_FLAGS=-static -static-libgcc -static-libstdc++",
      // Windows 7 API baseline: the distribution's mingw-w64 headers predate the
      // Windows 11 thread power-throttling opt-out that ggml enables at 0x0602,
      // which is an optional scheduling hint, not a correctness requirement.
      "-DCMAKE_C_FLAGS=-D_WIN32_WINNT=0x0601", "-DCMAKE_CXX_FLAGS=-D_WIN32_WINNT=0x0601");
  } else if (platform === "darwin") {
    if (typeof sdkPath !== "string" || !sdkPath.startsWith("/") || /[\r\n\0]/u.test(sdkPath)) throw new Error("An explicit macOS SDK is required");
    args.push("-DCMAKE_C_COMPILER=/usr/bin/clang", "-DCMAKE_CXX_COMPILER=/usr/bin/clang++",
      `-DCMAKE_OSX_ARCHITECTURES=${arch === "x64" ? "x86_64" : "arm64"}`,
      `-DCMAKE_OSX_DEPLOYMENT_TARGET=${WHISPER_SOURCE.macosMinimumVersion}`, `-DCMAKE_OSX_SYSROOT=${sdkPath}`,
      "-DGGML_METAL_EMBED_LIBRARY=ON", "-DGGML_CPU_ARM_ARCH=armv8-a");
  } else args.push("-DCMAKE_C_COMPILER=/usr/bin/cc", "-DCMAKE_CXX_COMPILER=/usr/bin/c++");
  return args;
}

function command(executable, args, { cwd, env, timeout = 60_000, output = false } = {}) {
  const result = spawnSync(executable, args, { cwd, env, shell: false, timeout, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", stdio: output ? "inherit" : "pipe" });
  if (result.error || result.status !== 0) throw new Error(`Whisper build command failed: ${executable}`, { cause: result.error ?? new Error(result.stderr?.slice(-2000) || `exit ${result.status}`) });
  return result.stdout?.trim() ?? "";
}

async function sourceArchive(cache, sourceArchivePath) {
  if (sourceArchivePath) return readPlainFile(resolve(sourceArchivePath), MAX_SOURCE_ARCHIVE_BYTES).bytes;
  const path = join(cache, `${WHISPER_SOURCE.archiveSha256}.tar.gz`);
  if (existsSync(path)) return readPlainFile(path, MAX_SOURCE_ARCHIVE_BYTES).bytes;
  console.log("[whisper-engine] downloading pinned source (no models)");
  const response = await fetch(WHISPER_SOURCE.archiveUrl, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_SOURCE_ARCHIVE_BYTES) throw new Error("Could not download bounded Whisper source");
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_SOURCE_ARCHIVE_BYTES) throw new Error("Whisper source download is too large");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (sha256(bytes) !== WHISPER_SOURCE.archiveSha256) throw new Error("Whisper source archive checksum mismatch");
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  return bytes;
}

export function createWhisperNotices(source) {
  const items = ["AgenC bundled local Whisper engine", "", `whisper.cpp ${WHISPER_SOURCE.version} (${WHISPER_SOURCE.commit})`,
    "Source: https://github.com/ggml-org/whisper.cpp", "whisper.cpp and bundled ggml: see whisper.cpp-LICENSE.",
    "No speech-recognition model weights are included in this engine artifact.", "",
    "The CLI includes the following upstream audio-decoder utilities. Their complete",
    "license alternatives are copied verbatim from this pinned source archive.", ""];
  for (const [name, marker] of [["miniaudio.h", "This software is available as a choice of the following licenses."], ["stb_vorbis.c", "This software is available under 2 licenses -- choose whichever you prefer."]]) {
    const text = readFileSync(join(source, "examples", name), "utf8"), start = text.lastIndexOf(marker), end = text.indexOf("*/", start);
    if (start < 0 || end < start || end - start > 15_000) throw new Error("Pinned third-party license marker is missing");
    items.push(`=== ${name} ===`, text.slice(start, end).trim(), "");
  }
  items.push("=== OpenAI Whisper model weights (downloaded separately) ===",
    "The selected Base or Small weights are downloaded only when requested.",
    "Upstream license snapshot: https://github.com/openai/whisper/blob/6e3be77e1a105e59086e3e21ff5f609fd6fa89a5/LICENSE",
    readFileSync(join(projectRoot, "packaging/licenses/whisper-model-LICENSE"), "utf8").trim(), "");
  return `${items.join("\n")}\n`;
}

export async function buildWhisperEngine({ platform = process.platform, arch = process.arch, artifactsDirectory = process.env.AGENC_WHISPER_ENGINE_ARTIFACTS_DIR || join(projectRoot, "build/whisper-engine-artifacts"), cacheDirectory = join(projectRoot, "build/whisper-engine-cache"), sourceArchivePath, reuse = false } = {}) {
  const target = requireNativeTarget(platform, arch);
  if (reuse && existsSync(join(artifactsDirectory, target))) {
    const { source, manifest } = verifyWhisperArtifact({ artifactsDirectory: resolve(artifactsDirectory), platform, arch });
    console.log(`[whisper-engine] reusing fully verified ${target}; ${source}`);
    return { destination: source, manifest, reused: true };
  }
  // Only tool lookup inherits PATH. Do not forward CFLAGS, LDFLAGS, CMAKE_PREFIX_PATH,
  // loader/proxy variables or host credentials into third-party build commands.
  const env = { PATH: platform === "darwin" ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" : "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" };
  command("cmake", ["--version"], { env }); command("make", ["--version"], { env });
  const sdkPath = platform === "darwin" ? command("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"], { env }) : undefined;
  command(platform === "darwin" ? "/usr/bin/clang++" : platform === "win32" ? "/usr/bin/x86_64-w64-mingw32-g++" : "/usr/bin/c++", ["--version"], { env });
  const artifacts = checkedDirectory(resolve(artifactsDirectory), { create: true });
  const cache = checkedDirectory(resolve(cacheDirectory), { create: true, privateMode: true });
  const destination = join(artifacts, target);
  if (existsSync(destination)) throw new Error("Whisper build refuses to replace an existing artifact");
  const entries = parseSourceArchive(await sourceArchive(cache, sourceArchivePath));
  const work = mkdtempSync(join(cache, "build-"));
  const staging = mkdtempSync(join(artifacts, `.whisper-${target}-`));
  try {
    // Archive builds have no Git metadata. Stop CMake's git probes from reading
    // the enclosing Desktop checkout or the user's global Git configuration.
    env.GIT_CEILING_DIRECTORIES = work;
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    const source = join(work, "source"), build = join(work, "build");
    mkdirSync(source, { mode: 0o700 });
    // All entries are fully validated before any archive-controlled path is written.
    for (const entry of entries) {
      const path = join(source, entry.path);
      if (entry.type === "directory") mkdirSync(path, { recursive: true, mode: 0o700 });
      else { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); writeFileSync(path, entry.data, { flag: "wx", mode: 0o600 }); }
    }
    console.log(`[whisper-engine] configuring ${target}; static ggml/whisper, no runtime package-manager libraries`);
    command("cmake", cmakeArguments({ platform, arch, sourceDirectory: source, buildDirectory: build, sdkPath }), { cwd: work, env, output: true, timeout: 180_000 });
    command("cmake", ["--build", build, "--target", "whisper-cli", "--parallel", String(Math.min(6, availableParallelism()))], { cwd: work, env, output: true, timeout: 900_000 });
    const binary = readPlainFile(join(build, whisperExecutable(platform))).bytes;
    const inspected = inspectEngineBinary(binary, platform, arch);
    if (platform === "darwin") {
      const symbols = command("/usr/bin/nm", [join(build, "bin/whisper-cli")], { env });
      if (!symbols.includes("_ggml_metallib_start") || !symbols.includes("_ggml_metallib_end")) throw new Error("Metal library was not embedded");
    }
    mkdirSync(join(staging, "bin"), { mode: 0o755 }); mkdirSync(join(staging, "licenses"), { mode: 0o755 });
    const contents = [binary, readFileSync(join(source, "LICENSE")), Buffer.from(createWhisperNotices(source))];
    const files = whisperFiles(platform).map((path, index) => {
      const bytes = contents[index], mode = path === whisperExecutable(platform) ? 0o755 : 0o644;
      writeFileSync(join(staging, path), bytes, { flag: "wx", mode }); chmodSync(join(staging, path), mode);
      return { path, type: "file", bytes: bytes.length, sha256: sha256(bytes), mode };
    });
    const manifest = { schemaVersion: 1, engine: "whisper.cpp", version: WHISPER_SOURCE.version,
      source: { repository: WHISPER_SOURCE.repository, commit: WHISPER_SOURCE.commit, archiveSha256: WHISPER_SOURCE.archiveSha256 },
      platform, arch, executable: whisperExecutable(platform), digestPhase: "pre-sign", files };
    writeFileSync(join(staging, WHISPER_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o644 });
    chmodSync(staging, 0o755);
    if (existsSync(destination)) throw new Error("Whisper artifact appeared during build");
    renameSync(staging, destination);
    console.log(`[whisper-engine] verified ${target}; ${binary.length} bytes; system dependencies only (${inspected.dependencies.length}); ${destination}`);
    return { destination, manifest };
  } finally {
    rmSync(work, { recursive: true, force: true });
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { platform: { type: "string" }, arch: { type: "string" }, "artifacts-dir": { type: "string" }, "cache-dir": { type: "string" }, "source-archive": { type: "string" }, reuse: { type: "boolean", default: false } }, strict: true });
  buildWhisperEngine({ platform: values.platform, arch: values.arch, artifactsDirectory: values["artifacts-dir"], cacheDirectory: values["cache-dir"], sourceArchivePath: values["source-archive"], reuse: values.reuse }).catch(error => { console.error(error); process.exitCode = 1; });
}
