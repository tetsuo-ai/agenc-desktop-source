#!/usr/bin/env node
import { createHash } from "node:crypto";
import { constants, chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WHISPER_DIRECTORY = "agenc-whisper";
export const WHISPER_MANIFEST = "engine-manifest.json";
export const WHISPER_EXECUTABLE = "bin/whisper-cli";
export const WHISPER_NOTICES = ["licenses/whisper.cpp-LICENSE", "licenses/THIRD-PARTY-NOTICES.txt"];
export const WHISPER_FILES = [WHISPER_EXECUTABLE, ...WHISPER_NOTICES];
/** Windows executables carry the .exe suffix; every other target keeps the bare name. */
export const whisperExecutable = (platform) => platform === "win32" ? `${WHISPER_EXECUTABLE}.exe` : WHISPER_EXECUTABLE;
export const whisperFiles = (platform) => [whisperExecutable(platform), ...WHISPER_NOTICES];
/** Import names a statically linked mingw-w64 build may legitimately carry. */
const WINDOWS_SYSTEM_IMPORTS = new Set(["kernel32.dll", "msvcrt.dll", "advapi32.dll", "user32.dll", "shell32.dll", "ole32.dll", "ws2_32.dll", "bcrypt.dll", "ntdll.dll"]);
export const MAX_ENGINE_BYTES = 64 * 1024 * 1024;
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const WHISPER_SOURCE = Object.freeze(JSON.parse(readFileSync(join(projectRoot, "packaging/whisper-source.json"), "utf8")));
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function validateTarget(platform, arch) {
  if (!WHISPER_SOURCE.targets.includes(`${platform}-${arch}`)) throw new Error("Unsupported Whisper engine target");
  return `${platform}-${arch}`;
}

/** Build/stage roots are explicit local directories, never symlinks or shared writable roots. */
export function checkedDirectory(path, { create = false, privateMode = false } = {}) {
  if (typeof path !== "string" || !isAbsolute(path) || /[\x00-\x1f\x7f]/u.test(path) || resolve(path) === dirname(resolve(path))) throw new Error("Expected an absolute, non-root directory");
  if (create && !existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (process.getuid && info.uid !== process.getuid()) || (info.mode & (privateMode ? 0o077 : 0o022))) throw new Error("Whisper directory must be owned, non-symlink and not shared writable");
  return realpathSync(path);
}

export function readPlainFile(path, maximumBytes = MAX_ENGINE_BYTES) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o7022) || (process.getuid && info.uid !== process.getuid()) || info.size <= 0 || info.size > maximumBytes) throw new Error("Unsafe Whisper file type, mode, owner or size");
    return { bytes: readFileSync(fd), mode: info.mode & 0o777 };
  } finally { closeSync(fd); }
}

function cString(bytes, offset, end) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= end || end > bytes.length) throw new Error("Invalid binary string offset");
  const zero = bytes.indexOf(0, offset);
  if (zero < offset || zero >= end) throw new Error("Unterminated binary string");
  return bytes.subarray(offset, zero).toString("utf8");
}

/** Never execute a candidate to inspect it. Reject non-system dynamic dependencies. */
export function inspectEngineBinary(bytes, platform, arch) {
  validateTarget(platform, arch);
  if (!Buffer.isBuffer(bytes) || bytes.length < 64 || bytes.length > MAX_ENGINE_BYTES) throw new Error("Invalid engine binary size");
  const dependencies = [];
  if (platform === "win32") {
    // PE32+ x64 executable, not a DLL, with an import table naming only Windows
    // system libraries: a whisper-cli.exe that needs libstdc++-6.dll, winpthread
    // or the MSVC runtime is rejected here rather than failing on the user's PC.
    if (bytes.readUInt16LE(0) !== 0x5a4d) throw new Error("Engine is not a Windows executable");
    const pe = bytes.readUInt32LE(0x3c);
    if (pe < 0x40 || pe + 24 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) throw new Error("Invalid PE header");
    const machine = bytes.readUInt16LE(pe + 4), sectionCount = bytes.readUInt16LE(pe + 6), optionalSize = bytes.readUInt16LE(pe + 20), characteristics = bytes.readUInt16LE(pe + 22);
    if (machine !== 0x8664 || arch !== "x64") throw new Error("Engine is not an x64 PE executable");
    if (!(characteristics & 0x2) || characteristics & 0x2000) throw new Error("Engine is not a PE executable image");
    const optional = pe + 24;
    if (optionalSize < 240 || optional + optionalSize > bytes.length || bytes.readUInt16LE(optional) !== 0x20b) throw new Error("Engine is not a PE32+ image");
    if (!sectionCount || sectionCount > 96 || optional + optionalSize + sectionCount * 40 > bytes.length) throw new Error("Invalid PE section table");
    const sections = [];
    for (let i = 0; i < sectionCount; i++) {
      const offset = optional + optionalSize + i * 40;
      sections.push({ virtualSize: bytes.readUInt32LE(offset + 8), virtualAddress: bytes.readUInt32LE(offset + 12), rawSize: bytes.readUInt32LE(offset + 16), rawPointer: bytes.readUInt32LE(offset + 20) });
    }
    const fileOffset = (rva) => {
      const section = sections.find(s => rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.rawSize));
      if (!section || rva - section.virtualAddress >= section.rawSize) throw new Error("PE address outside file data");
      const offset = section.rawPointer + (rva - section.virtualAddress);
      if (offset >= bytes.length) throw new Error("PE address outside file data");
      return offset;
    };
    if (bytes.readUInt32LE(optional + 108) < 2) throw new Error("PE image has no import directory");
    const importRva = bytes.readUInt32LE(optional + 120), importSize = bytes.readUInt32LE(optional + 124);
    if (!importRva || importSize < 40) throw new Error("PE image has no import table");
    let descriptor = fileOffset(importRva);
    for (let i = 0; i < 64; i++, descriptor += 20) {
      if (descriptor + 20 > bytes.length) throw new Error("Truncated PE import table");
      if (bytes.subarray(descriptor, descriptor + 20).every(byte => byte === 0)) break;
      const nameOffset = fileOffset(bytes.readUInt32LE(descriptor + 12));
      const name = cString(bytes, nameOffset, Math.min(bytes.length, nameOffset + 256));
      if (!WINDOWS_SYSTEM_IMPORTS.has(name.toLowerCase())) throw new Error("Whisper engine has a non-system dynamic dependency");
      dependencies.push(name);
    }
    if (!dependencies.length) throw new Error("PE image has no import table");
  } else if (platform === "darwin") {
    if (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== (arch === "arm64" ? 0x0100000c : 0x01000007) || bytes.readUInt32LE(12) !== 2) throw new Error("Engine is not the expected thin Mach-O executable");
    const count = bytes.readUInt32LE(16), size = bytes.readUInt32LE(20), end = 32 + size;
    if (!count || count > 4096 || end > bytes.length) throw new Error("Invalid Mach-O load commands");
    let offset = 32;
    for (let i = 0; i < count; i++) {
      if (offset + 8 > end) throw new Error("Truncated Mach-O command");
      const command = bytes.readUInt32LE(offset), length = bytes.readUInt32LE(offset + 4);
      if (length < 8 || length % 4 || offset + length > end) throw new Error("Invalid Mach-O command size");
      if ([0xc, 0x80000018, 0x8000001f, 0x20, 0x80000023].includes(command)) {
        if (length < 24) throw new Error("Invalid Mach-O library command");
        const library = cString(bytes, offset + bytes.readUInt32LE(offset + 8), offset + length);
        if (!/^\/(?:usr\/lib\/|System\/Library\/Frameworks\/)[^\x00-\x1f]+$/u.test(library) || library.split("/").includes("..")) throw new Error("Whisper engine has a non-system dynamic dependency");
        dependencies.push(library);
      }
      // RPATH is unnecessary with entirely absolute system install names.
      if (command === 0x8000001c) throw new Error("Whisper engine must not contain runtime search paths");
      offset += length;
    }
    if (offset !== end) throw new Error("Invalid Mach-O command extent");
  } else {
    if (bytes.toString("hex", 0, 6) !== "7f454c460201" || bytes.readUInt16LE(18) !== 62 || ![2, 3].includes(bytes.readUInt16LE(16))) throw new Error("Engine is not an x64 ELF executable");
    const number = (offset) => { const value = bytes.readBigUInt64LE(offset); if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("ELF offset overflow"); return Number(value); };
    const phoff = number(32), phsize = bytes.readUInt16LE(54), count = bytes.readUInt16LE(56);
    if (!count || phsize !== 56 || count > 1024 || phoff + phsize * count > bytes.length) throw new Error("Invalid ELF program headers");
    const loads = []; let dynamic;
    for (let i = 0; i < count; i++) {
      const offset = phoff + i * phsize, type = bytes.readUInt32LE(offset), fileOffset = number(offset + 8), vaddr = number(offset + 16), size = number(offset + 32);
      if (fileOffset + size > bytes.length) throw new Error("Invalid ELF segment");
      if (type === 1) loads.push({ fileOffset, vaddr, size });
      if (type === 2) { if (dynamic) throw new Error("Duplicate ELF dynamic segment"); dynamic = { fileOffset, size }; }
      if (type === 3 && cString(bytes, fileOffset, fileOffset + size) !== "/lib64/ld-linux-x86-64.so.2") throw new Error("Unsupported ELF interpreter");
    }
    if (dynamic) {
      let stringAddress, stringSize; const needed = [];
      for (let offset = dynamic.fileOffset; offset + 16 <= dynamic.fileOffset + dynamic.size; offset += 16) {
        const tag = number(offset), value = number(offset + 8);
        if (!tag) break;
        if (tag === 1) needed.push(value);
        if (tag === 5) stringAddress = value;
        if (tag === 10) stringSize = value;
        if (tag === 15 || tag === 29) throw new Error("Whisper engine must not contain runtime search paths");
      }
      const segment = loads.find(load => stringAddress >= load.vaddr && stringAddress + stringSize <= load.vaddr + load.size);
      if (needed.length && (!segment || !stringSize)) throw new Error("Invalid ELF library strings");
      for (const offset of needed) {
        const start = segment.fileOffset + stringAddress - segment.vaddr;
        const name = cString(bytes, start + offset, start + stringSize);
        if (!["libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "ld-linux-x86-64.so.2", "libstdc++.so.6", "libgcc_s.so.1"].includes(name)) throw new Error("Whisper engine has a non-system dynamic dependency");
        dependencies.push(name);
      }
    }
  }
  return { platform, arch, dependencies };
}

export function validateEngineManifest(value, platform, arch) {
  validateTarget(platform, arch);
  const source = WHISPER_SOURCE;
  if (!value || value.schemaVersion !== 1 || value.engine !== "whisper.cpp" || value.version !== source.version || value.platform !== platform || value.arch !== arch || value.executable !== whisperExecutable(platform) || value.digestPhase !== "pre-sign" || value.source?.repository !== source.repository || value.source?.commit !== source.commit || value.source?.archiveSha256 !== source.archiveSha256 || !Array.isArray(value.files) || value.files.length !== WHISPER_FILES.length) throw new Error("Whisper manifest does not match the pinned source and target");
  if (Object.keys(value).some(key => !["schemaVersion", "engine", "version", "source", "platform", "arch", "executable", "digestPhase", "files"].includes(key)) || Object.keys(value.source).some(key => !["repository", "commit", "archiveSha256"].includes(key))) throw new Error("Unexpected Whisper manifest fields");
  const paths = new Set();
  for (const file of value.files) {
    if (!file || Object.keys(file).some(key => !["path", "type", "bytes", "sha256", "mode"].includes(key)) || !whisperFiles(platform).includes(file.path) || paths.has(file.path) || file.type !== "file" || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > (file.path === whisperExecutable(platform) ? MAX_ENGINE_BYTES : 100_000) || !/^[a-f0-9]{64}$/u.test(file.sha256) || file.mode !== (file.path === whisperExecutable(platform) ? 0o755 : 0o644)) throw new Error("Invalid Whisper manifest file entry");
    paths.add(file.path);
  }
  return value;
}

function exactTree(root, platform) {
  const paths = [];
  function visit(directory, prefix) {
    for (const name of readdirSync(directory)) {
      const path = prefix ? `${prefix}/${name}` : name, full = join(directory, name), info = lstatSync(full);
      if (info.isSymbolicLink()) throw new Error("Whisper artifact contains a symbolic link");
      if (info.isDirectory()) {
        if (!["bin", "licenses"].includes(path) || info.mode & 0o022) throw new Error("Unexpected Whisper artifact directory");
        visit(full, path);
      } else if (info.isFile()) paths.push(path);
      else throw new Error("Unexpected Whisper artifact file type");
    }
  }
  visit(root, "");
  if (JSON.stringify(paths.sort()) !== JSON.stringify([...whisperFiles(platform), WHISPER_MANIFEST].sort())) throw new Error("Whisper artifact has missing or unexpected files");
}

export function verifyWhisperArtifact({ artifactsDirectory, platform, arch }) {
  const target = validateTarget(platform, arch);
  const artifacts = checkedDirectory(artifactsDirectory);
  const source = checkedDirectory(join(artifacts, target));
  exactTree(source, platform);
  const loadedManifest = readPlainFile(join(source, WHISPER_MANIFEST), 16_384);
  if (loadedManifest.mode !== 0o644) throw new Error("Invalid Whisper manifest mode");
  const manifestBytes = loadedManifest.bytes;
  const manifest = validateEngineManifest(JSON.parse(manifestBytes.toString("utf8")), platform, arch);
  const files = manifest.files.map(file => {
    const loaded = readPlainFile(join(source, file.path), file.bytes);
    if (loaded.bytes.length !== file.bytes || loaded.mode !== file.mode || sha256(loaded.bytes) !== file.sha256) throw new Error("Whisper artifact digest, size or mode mismatch");
    return { ...file, content: loaded.bytes };
  });
  const binary = inspectEngineBinary(files.find(file => file.path === whisperExecutable(platform)).content, platform, arch);
  return { source, manifest, manifestBytes, files, binary };
}

export async function stageWhisperEngine({ artifactsDirectory, resourcesDirectory, platform, arch }) {
  const { manifest, manifestBytes, files } = verifyWhisperArtifact({ artifactsDirectory, platform, arch });
  const resources = checkedDirectory(resourcesDirectory);
  const destination = join(resources, WHISPER_DIRECTORY);
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error("Whisper staging refuses to replace an existing destination");
  const temporary = mkdtempSync(join(resources, ".agenc-whisper-stage-"));
  try {
    for (const directory of ["bin", "licenses"]) mkdirSync(join(temporary, directory), { mode: 0o755 });
    for (const file of files) {
      writeFileSync(join(temporary, file.path), file.content, { flag: "wx", mode: file.mode });
      chmodSync(join(temporary, file.path), file.mode);
    }
    writeFileSync(join(temporary, WHISPER_MANIFEST), manifestBytes, { flag: "wx", mode: 0o644 });
    chmodSync(temporary, 0o755);
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error("Whisper destination appeared during staging");
    renameSync(temporary, destination);
    return { destination, executablePath: join(destination, whisperExecutable(platform)), manifest };
  } finally { if (existsSync(temporary)) rmSync(temporary, { recursive: true, force: true }); }
}
