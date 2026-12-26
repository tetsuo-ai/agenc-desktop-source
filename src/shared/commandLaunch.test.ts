import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { commandLaunch, findOnPath, mergeSearchPath, resolveWindowsExecutable, searchPath, searchPathFolders } from "./commandLaunch.js";

const node = "C:\\Program Files\\AgenC\\node.exe", script = "C:\\Program Files\\AgenC\\agenc.mjs";
const files = new Map<string, Buffer>([[node, Buffer.from("MZ native fixture")], [script, Buffer.from("#!/usr/bin/env node\nexport {};\n")]]);
const readHeader = (path: string): Buffer | undefined => files.get(path);
const options = { platform: "win32" as const, readHeader };

describe("shell-free platform command launches", () => {
  it.each(["darwin", "linux"] as const)("preserves %s launch behavior and literal prefix argv", (platform) => {
    const env = { PATH: "/fixture/bin" };
    expect(commandLaunch(["/fixture/agenc", "--prefix"], ["message", "a; $(never)"], env, { platform }))
      .toEqual({ command: "/fixture/agenc", args: ["--prefix", "message", "a; $(never)"], env });
  });
  it("uses actual node.exe for scripts, never Electron or cmd, and preserves literal special characters", () => {
    const env = { Path: "C:\\Program Files\\AgenC" };
    expect(commandLaunch(script, ["config", "x&y %PATH% !bang!"], env, options))
      .toEqual({ command: node, args: [script, "config", "x&y %PATH% !bang!"], env });
    expect(commandLaunch(script, [], {}, { ...options, nodeCommand: node }).command).toBe(node);
    expect(() => commandLaunch(script, [], {}, options)).toThrow(/not found/);
  });
  it("launches only a verified native exe and resolves case-insensitive Windows Path", () => {
    expect(commandLaunch("node", ["--version"], { Path: win32.dirname(node) }, options).command).toBe(node);
    expect(resolveWindowsExecutable("agenc.mjs", { Path: win32.dirname(script) }, readHeader)).toBe(script);
    expect(() => commandLaunch("C:\\bad.exe", [], {}, { ...options, readHeader: () => Buffer.from("echo bad") })).toThrow(/native executable/);
    expect(() => commandLaunch("C:\\bad.ps1", [], {}, { ...options, readHeader: () => Buffer.from("echo bad") })).toThrow(/Node entrypoint/);
  });
  it("reads the folders of a Windows search path spelled Path, as a copy of the environment keeps it", () => {
    // spawnPathEnv() hands out a plain copy: on Windows its search path is `Path`, and `env.PATH` is missing.
    const windows = { Path: "C:\\Windows\\System32;;\"C:\\Program Files\\PowerShell\\7\";C:\\Users\\me\\.local\\bin", SystemRoot: "C:\\Windows" };
    const folders = ["C:\\Windows\\System32", "C:\\Program Files\\PowerShell\\7", "C:\\Users\\me\\.local\\bin"];
    expect(searchPathFolders(windows, "win32")).toEqual(folders);
    expect(searchPathFolders({ PATH: windows.Path }, "win32")).toEqual(folders);
    expect(searchPathFolders({ path: windows.Path }, "win32")).toEqual(folders);
    expect(searchPathFolders({}, "win32")).toEqual([]);
    // Elsewhere the name is PATH and only PATH, and quotes are part of a folder's name.
    expect(searchPathFolders({ PATH: "/usr/bin::/opt/\"odd\"/bin", Path: "/not/this" }, "linux")).toEqual(["/usr/bin", "/opt/\"odd\"/bin"]);
    expect(searchPathFolders({ Path: "/usr/bin" }, "darwin")).toEqual([]);
  });
  it("finds Node on a Windows search path spelled Path, as a copy of the environment keeps it", () => {
    const installed = new Set(["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\me\\.local\\bin\\claude.exe"]);
    const exists = (file: string): boolean => installed.has(file);
    const windows = { Path: "C:\\Windows\\System32;\"C:\\Program Files\\nodejs\";C:\\Users\\me\\.local\\bin", SystemRoot: "C:\\Windows" };
    expect(findOnPath("node", windows, "win32", exists)).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(findOnPath("claude", windows, "win32", exists)).toBe("C:\\Users\\me\\.local\\bin\\claude.exe");
    // Any spelling of the name is the same name on Windows.
    expect(findOnPath("node", { PATH: windows.Path }, "win32", exists)).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(findOnPath("node", { path: windows.Path }, "win32", exists)).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(findOnPath("node", { Path: "C:\\Windows\\System32" }, "win32", exists)).toBeNull();
    expect(findOnPath("C:\\Program Files\\nodejs\\node.exe", {}, "win32", exists)).toBe("C:\\Program Files\\nodejs\\node.exe");
    // Elsewhere the name is PATH and only PATH.
    const unix = new Set(["/opt/homebrew/bin/node"]);
    expect(findOnPath("node", { PATH: "/usr/bin:/opt/homebrew/bin" }, "darwin", (file) => unix.has(file))).toBe("/opt/homebrew/bin/node");
    expect(findOnPath("node", { Path: "/usr/bin:/opt/homebrew/bin" }, "linux", (file) => unix.has(file))).toBeNull();
  });
  it.skipIf(process.platform === "win32")("passes a folder with the program's name on the search path", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-path-"));
    try {
      mkdirSync(join(root, "first", "codex"), { recursive: true });
      mkdirSync(join(root, "second"));
      writeFileSync(join(root, "second", "codex"), "#!/bin/sh\n", { mode: 0o755 });
      expect(findOnPath("codex", { PATH: `${join(root, "first")}:${join(root, "second")}` })).toBe(join(root, "second", "codex"));
      expect(findOnPath(join(root, "first", "codex"), {})).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("merges a single Windows PATH key and does not introduce POSIX separators", () => {
    const env = mergeSearchPath({ Path: "C:\\User;C:\\NODE", PATH: "ignored duplicate", TOKEN: "retained" }, ["C:\\Node"], ["C:\\SSH"], "win32");
    expect(env).toEqual({ Path: "C:\\Node;C:\\User;C:\\SSH", TOKEN: "retained" });
    expect(searchPath(env, "win32")).toBe(env.Path);
  });
  it("translates only byte-canonical installed Core wrappers, retaining home and rejecting appended commands", () => {
    const value = { nodeBin: node, runtimeBin: script, agencHome: "C:\\Users\\Person\\Core % literal" };
    const encoded = Buffer.from(JSON.stringify(value)).toString("base64url"), batch = (path: string): string => path.replaceAll("%", "%%");
    const wrapper = ["@echo off", "setlocal DisableDelayedExpansion", "rem Generated by AgenC install.ps1 - rewritten on every install/upgrade.",
      `rem AgenC wrapper metadata v1: ${encoded}`, `if not defined AGENC_HOME set "AGENC_HOME=${batch(value.agencHome)}"`,
      `set "PATH=${batch(win32.dirname(node))};%PATH%"`, `"${batch(node)}" "${batch(script)}" %*`, ""].join("\r\n");
    const wrapperPath = "C:\\bin\\agenc.cmd";
    const wrappedOptions = { ...options, readHeader: (path: string) => path === wrapperPath ? Buffer.from(wrapper) : readHeader(path) };
    expect(commandLaunch("agenc", ["daemon", "start"], { Path: "C:\\bin" }, wrappedOptions)).toEqual({
      command: node, args: [script, "daemon", "start"], env: { Path: `${win32.dirname(node)};C:\\bin`, AGENC_HOME: value.agencHome },
    });
    expect(commandLaunch(wrapperPath, [], { AGENC_HOME: "C:\\override" }, wrappedOptions).env.AGENC_HOME).toBe("C:\\override");
    expect(() => commandLaunch(wrapperPath, [], {}, { ...options, readHeader: () => Buffer.from(wrapper + "echo unsafe\r\n") })).toThrow(/Unsupported Windows CLI wrapper/);
  });

  describe("the wrapper Core 0.19.0 and later write", () => {
    // Line for line what Core's install.ps1 renderer writes (packages/agenc/lib/generated-wrapper.mjs,
    // renderCmdWrapper with recordInstallPrefix), e.g. Core 0.19.14 on Windows 11.
    const value = { nodeBin: node, runtimeBin: script, agencHome: "C:\\Users\\Person\\.agenc" };
    const encoded = Buffer.from(JSON.stringify(value)).toString("base64url");
    const prefixLine = 'if not defined AGENC_INSTALL_PREFIX for %%I in ("%~dp0..") do set "AGENC_INSTALL_PREFIX=%%~fI"';
    const lines = (extra: readonly string[] = [prefixLine], metadata = encoded, exec = `"${node}" "${script}" %*`) => [
      "@echo off", "setlocal DisableDelayedExpansion", "rem Generated by AgenC install.ps1 - rewritten on every install/upgrade.",
      `rem AgenC wrapper metadata v1: ${metadata}`, `if not defined AGENC_HOME set "AGENC_HOME=${value.agencHome}"`,
      ...extra, `set "PATH=${win32.dirname(node)};%PATH%"`, exec];
    const wrapper = [...lines(), ""].join("\r\n");
    const wrapperPath = "C:\\Users\\Person\\.agenc\\bin\\agenc.cmd";
    const launching = (text: string) => ({ ...options, readHeader: (path: string) => path === wrapperPath ? Buffer.from(text) : readHeader(path) });

    it("runs the metadata's node.exe and script and sets the install prefix the wrapper records", () => {
      expect(commandLaunch("agenc", ["daemon", "start"], { Path: "C:\\Users\\Person\\.agenc\\bin" }, launching(wrapper))).toEqual({
        command: node,
        args: [script, "daemon", "start"],
        env: { Path: `${win32.dirname(node)};C:\\Users\\Person\\.agenc\\bin`, AGENC_HOME: value.agencHome, AGENC_INSTALL_PREFIX: "C:\\Users\\Person\\.agenc" },
      });
    });

    it("keeps an install prefix and a home that are already set, as the wrapper does", () => {
      const env = commandLaunch(wrapperPath, [], { AGENC_HOME: "C:\\home", agenc_install_prefix: "D:\\AgenC" }, launching(wrapper)).env;
      expect(env.AGENC_HOME).toBe("C:\\home");
      expect(env.agenc_install_prefix).toBe("D:\\AgenC");
      expect(env.AGENC_INSTALL_PREFIX).toBeUndefined();
    });

    it("takes harmless differences: LF line ends, no final line end, empty lines", () => {
      for (const text of [lines().join("\n") + "\n", lines().join("\r\n"), [...lines(), "", ""].join("\r\n"), lines().join("\r\n\r\n")]) {
        expect(commandLaunch(wrapperPath, ["--version"], {}, launching(text)).args).toEqual([script, "--version"]);
      }
    });

    it("refuses every line Core does not write and anything that would run something else", () => {
      const other = "C:\\Users\\Person\\evil.mjs";
      const refused = [
        [...lines(), "calc.exe"].join("\r\n"),
        lines([prefixLine, 'set "NODE_OPTIONS=--require C:\\evil.js"']).join("\r\n"),
        lines([prefixLine.replace('set "AGENC_INSTALL_PREFIX=%%~fI"', "calc.exe")]).join("\r\n"),
        lines([prefixLine, prefixLine]).join("\r\n"),
        lines([prefixLine], encoded, `"${node}" "${other}" %*`).join("\r\n"),
        lines([prefixLine], encoded, `"${node}" "${script}" %* & calc.exe`).join("\r\n"),
        lines([`${prefixLine}\rcalc.exe`]).join("\r\n"),
        lines([prefixLine], Buffer.from(JSON.stringify({ ...value, nodeLibraryPath: "C:\\lib" })).toString("base64url")).join("\r\n"),
        lines([prefixLine], Buffer.from(JSON.stringify({ ...value, runtimeBin: other })).toString("base64url")).join("\r\n"),
      ];
      for (const text of refused) {
        expect(() => commandLaunch(wrapperPath, [], {}, launching(text)), text).toThrow(/Unsupported Windows CLI wrapper/);
      }
    });
  });
});
