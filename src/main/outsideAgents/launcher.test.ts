import { chatWallet } from "../chatWallet.js";
import { PI_MARKET_INSTRUCTIONS } from "./chat/piMarket.js";
import { createSellerEnv, withDshEnvironment, type SellerEnv } from "../market/hostLogin/shellEnv.js";
import { ownKeyReaders } from "../market/hostLogin/ownKeys.js";
import { acpTerminalLogin, builtinLogin } from "./signIn.js";
/**
 * Launching an outside agent: what each CLI is given, that no secret is in
 * argv or a file, the private folder's permissions, revocation when the tab
 * ends, (on Linux with bubblewrap) what the confined CLI can read, and (on
 * macOS with sandbox-exec) which processes it can signal.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildHarnessLaunch, BRIDGE_TOKEN_ENV, BRIDGE_SOCKET_ENV, chatArgs, chatServerNames, detectHarness, HARNESSES, messagesWall, oneShotArgs } from "./harnesses.js";
import { desktopFolders, desktopHermesRuntimeRoot, abstractSocketScope, assertProjectAllowed, bubblewrapCommand, canonicalPath, confinementAvailable, deniedPaths, outsideAgentEnv, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HERMES_GATEWAY_SCRIPT, OutsideAgentLauncher, spawnPiped, writePrivate } from "./launcher.js";
import { runPiped } from "./ownSession.js";
import type { TerminalProgram } from "../terminal.js";
import type { AgentProcess } from "./chat/engine.js";
import { FakeProcess } from "./chat/fakeProcess.js";
import type { PrivateHermes } from "./privateHermes.js";
import { ANTIGRAVITY_NEEDS_KEY, type GeminiKeySource } from "./antigravityKey.js";

const savedGeminiKey = (key: string | null, environment: NodeJS.ProcessEnv = {}): GeminiKeySource => ({
  savedKeyNames: () => key === null ? [] : ["GEMINI_API_KEY"], savedKey: name => name === "GEMINI_API_KEY" && key !== null ? key : undefined,
  environment: () => environment,
});

const TOKEN = "ab".repeat(32);
/** What follows the wall's "--": the abstract socket scope's step on this computer (if it has one), then the program. */
const walledProgram = (...program: string[]) => {
  const scope = abstractSocketScope();
  return [...(scope === null ? [] : [scope.file, ...scope.args]), ...program];
};
const BRIDGE = { command: "/opt/AgenC/agenc", args: ["/opt/AgenC/resources/outside-agents/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });
const temp = (root = tmpdir()) => { mkdirSync(root, { recursive: true }); const dir = mkdtempSync(join(root, "byoa-test-")); cleanup.push(dir); return dir; };

describe("harness launch commands", () => {
  it("gives Claude Code the bridge through --mcp-config and the instructions through --append-system-prompt", () => {
    const launch = buildHarnessLaunch("claude-code", { cliPath: "/usr/bin/claude", bridge: BRIDGE, configDir: "/tmp/agenc-oa-x", instructions: "Use market_find." });
    expect(launch.file).toBe("/usr/bin/claude");
    expect(launch.args).toEqual(["--mcp-config", "/tmp/agenc-oa-x/agenc-market-mcp.json", "--append-system-prompt", "Use market_find."]);
    const config = JSON.parse(launch.files[0]!.content);
    expect(config.mcpServers.agenc_market).toEqual({ type: "stdio", command: BRIDGE.command, args: BRIDGE.args,
      env: { ELECTRON_RUN_AS_NODE: "1", [BRIDGE_SOCKET_ENV]: `\${${BRIDGE_SOCKET_ENV}}`, [BRIDGE_TOKEN_ENV]: `\${${BRIDGE_TOKEN_ENV}}` } });
  });

  it("gives Codex the bridge through -c mcp_servers overrides, forwarding the bearer by name only", () => {
    const launch = buildHarnessLaunch("codex", { cliPath: "/usr/bin/codex", bridge: BRIDGE, configDir: "/tmp/x", instructions: 'Say "hi".' });
    expect(launch.files).toEqual([]);
    expect(launch.args).toEqual([
      "-c", 'mcp_servers.agenc_market.command="/opt/AgenC/agenc"',
      "-c", 'mcp_servers.agenc_market.args=["/opt/AgenC/resources/outside-agents/market-bridge.mjs"]',
      "-c", 'mcp_servers.agenc_market.env={ ELECTRON_RUN_AS_NODE = "1" }',
      "-c", `mcp_servers.agenc_market.env_vars=["${BRIDGE_SOCKET_ENV}", "${BRIDGE_TOKEN_ENV}"]`,
      "-c", 'developer_instructions="Say \\"hi\\"."',
    ]);
  });

  it("runs Codex without its own sandbox or its update prompt only inside Desktop's wall, where neither can work", () => {
    const outside = buildHarnessLaunch("codex", { cliPath: "/usr/bin/codex", bridge: BRIDGE, configDir: "/tmp/x", instructions: "i", externallySandboxed: true });
    expect(outside.args.slice(-4)).toEqual(["-c", "check_for_update_on_startup=false", "--sandbox", "danger-full-access"]);
    const unwalled = buildHarnessLaunch("codex", { cliPath: "/usr/bin/codex", bridge: BRIDGE, configDir: "/tmp/x", instructions: "i" }).args;
    expect(unwalled).not.toContain("--sandbox");
    expect(unwalled).not.toContain("check_for_update_on_startup=false");
    expect(buildHarnessLaunch("claude-code", { cliPath: "/usr/bin/claude", bridge: BRIDGE, configDir: "/tmp/x", instructions: "i", externallySandboxed: true }).args)
      .not.toContain("--sandbox");
  });

  it("one-shot runs pre-allow only market_find", () => {
    expect(oneShotArgs("claude-code", "x")).toEqual(["-p", "x", "--allowedTools", "mcp__agenc_market__market_find"]);
    expect(oneShotArgs("codex", "x")).toEqual(["-c", 'mcp_servers.agenc_market.tools.market_find.approval_mode="approve"', "exec", "--skip-git-repo-check", "x"]);
  });

  it("detects a CLI on PATH and reads only its version", async () => {
    const bin = temp();
    writeFileSync(join(bin, "codex"), "#!/bin/sh\necho 'codex-cli 9.9.9'\n", { mode: 0o755 });
    const run = vi.fn(async () => "codex-cli 9.9.9\n");
    expect(await detectHarness("codex", { PATH: bin }, run)).toEqual({ id: "codex", label: "Codex", installed: true, path: join(bin, "codex"), version: "codex-cli 9.9.9" });
    expect(run).toHaveBeenCalledWith(join(bin, "codex"), ["--version"]);
    expect((await detectHarness("claude-code", { PATH: bin }, run)).installed).toBe(false);
  });
});

describe("environment and denied paths", () => {
  it("drops Desktop's own variables, the keyring bus and agent sockets", () => {
    const env = outsideAgentEnv({ PATH: "/bin", HOME: "/h", AGENC_MARKET_RPC_URL: "https://key", AGENC_HOME: "/h/.agenc",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus", SSH_AUTH_SOCK: "/s", ELECTRON_RUN_AS_NODE: "1", OPENAI_API_KEY: "theirs" }, "codex");
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", OPENAI_API_KEY: "theirs" });
  });

  it("gives an agent no way to the person's display, session manager, input method or system bus", () => {
    // What GNOME gives an app it starts on Ubuntu 26.04 (names as on this PC, 2026-11-20; values made up where private).
    const session = { PATH: "/bin", HOME: "/h", LANG: "en_US.UTF-8", XDG_RUNTIME_DIR: "/run/user/1000", XDG_SESSION_TYPE: "wayland",
      XDG_CURRENT_DESKTOP: "ubuntu:GNOME", XMODIFIERS: "@im=ibus", QT_IM_MODULE: "ibus", GTK_MODULES: "gail:atk-bridge" };
    const reach = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", WAYLAND_SOCKET: "3", XAUTHORITY: "/run/user/1000/.mutter-Xwaylandauth.X",
      GNOME_SETUP_DISPLAY: "unix:/tmp/.X11-unix/X1", SESSION_MANAGER: "local/h:@/tmp/.ICE-unix/9,unix/h:/tmp/.ICE-unix/9",
      IBUS_ADDRESS: "unix:path=/h/.cache/ibus/dbus-x", AT_SPI_BUS_ADDRESS: "unix:path=/run/user/1000/at-spi/bus",
      DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/run/dbus/system_bus_socket" };
    for (const harness of ["claude-code", "codex", "grok", "pi", "acp:Local Peer"] as const) {
      expect(outsideAgentEnv({ ...session, ...reach }, harness)).toEqual(session);
    }
    // bubblewrap unsets them too, whatever the launch was handed.
    const args = bubblewrapCommand({ harness: "codex", home: "/h", cwd: "/h/p", userDataPath: "/h/ud", walletSocketDir: "/tmp/w",
      configDir: "/tmp/c", uid: 1000 }, { file: "/usr/bin/codex", args: [] }, { exists: () => null, scope: null }).args;
    for (const name of Object.keys(reach)) expect(args.join(" ")).toContain(`--unsetenv ${name} `);
  });

  it("gives an agent no provider key or other agent's variable its own docs do not name", () => {
    // The person's own settings, and a model key Desktop got for Core (an env-key provider). Values made up.
    const ordinary = { PATH: "/bin", HOME: "/h", LANG: "en_US.UTF-8", TERM: "xterm-256color", TMPDIR: "/t", HTTPS_PROXY: "http://proxy:3128",
      GIT_EDITOR: "vim", MCP_TIMEOUT: "30000" };
    const base = { ...ordinary, DEEPSEEK_API_KEY: "core-key", MODEL_API_KEY: "core-key", OPENAI_API_KEY: "k", ANTHROPIC_API_KEY: "k",
      XAI_API_KEY: "k", CLAUDE_CONFIG_DIR: "/h/.claude-work", CLAUDE_CODE_USE_BEDROCK: "1", CODEX_HOME: "/h/.codex-work", GROK_THEME: "dark",
      PI_CODING_AGENT_DIR: "/h/.pi-work", OPENCODE_CONFIG: "/h/oc.json", VSCODE_IPC_HOOK_CLI: "/t/vscode.sock", CURSOR_TRACE_ID: "c1" };
    const names = (harness: Parameters<typeof outsideAgentEnv>[1]) => Object.keys(outsideAgentEnv(base, harness)).sort();
    const kept = (...own: string[]) => [...Object.keys(ordinary), ...own].sort();
    expect(names("claude-code")).toEqual(kept("ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_USE_BEDROCK"));
    expect(names("codex")).toEqual(kept("OPENAI_API_KEY", "CODEX_HOME"));
    expect(names("grok")).toEqual(kept("XAI_API_KEY", "GROK_THEME"));
    // Multi-provider agents keep the provider keys their docs name, DeepSeek's among them; never a Core-only one.
    expect(names("pi")).toEqual(kept("ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "PI_CODING_AGENT_DIR"));
    expect(names("opencode")).toEqual(kept("ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "XAI_API_KEY", "OPENCODE_CONFIG"));
    // An agent the person registered documents nothing Desktop knows: it gets the ordinary variables only.
    expect(names("acp:Local Peer")).toEqual(kept());
  });

  it("gives an agent nothing of another agent's session that Desktop itself runs in", () => {
    // A developer's `npm run dev` in a Claude Code chat: the names its environment carries (values made up).
    const ordinary = { PATH: "/bin", HOME: "/h", TMPDIR: "/t", GIT_EDITOR: "true", MCP_TIMEOUT: "30000" };
    const base = { ...ordinary, CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "sdk-ts", CLAUDE_CODE_SESSION_ID: "s1",
      CLAUDE_CODE_MESSAGING_SOCKET: "/t/cc.sock", CLAUDE_CODE_MESSAGING_TOKEN: "session-secret", CLAUDE_CODE_SIMPLE: "1",
      CLAUDE_CODE_USER_EMAIL: "person@example.com", CLAUDE_CODE_EAGER_FLUSH: "1", CLAUDE_AGENT_SDK_MCP_NO_PREFIX: "1",
      AI_AGENT: "claude-code_2_harness", TRACEPARENT: "00-1-2-01", BAGGAGE: "k=v", USE_STAGING_OAUTH: "0",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9/proxy", ANTHROPIC_API_KEY: "session-key", CLAUDE_CONFIG_DIR: "/h/.claude-session",
      // Markers other agents set in what they start.
      CODEX_THREAD_ID: "t1", GROK_SESSION_ID: "g1", OPENCODE_SESSION_ID: "o1", PI_SESSION_ID: "p1", HERMES_SESSION_ID: "h1",
      ANTIGRAVITY_CSRF_TOKEN: "a1", GEMINI_CLI: "1" };
    for (const harness of ["claude-code", "codex", "grok", "opencode", "hermes", "pi", "antigravity"] as const) {
      expect(Object.keys(outsideAgentEnv(base, harness)).sort()).toEqual(Object.keys(ordinary).sort());
    }
  });

  it("denies the other harness's login but never the launched one's", () => {
    const plan: ConfinementPlan = { harness: "claude-code", home: "/h", cwd: "/h/p", userDataPath: "/h/.config/AgenC",
      controlSocketDir: "/tmp/agenc-dc-1", walletSocketDir: "/tmp/agenc-desktop-wallet-1", configDir: "/tmp/agenc-oa-1", uid: 1 };
    const denied = deniedPaths(plan);
    // /tmp is a link into /private on macOS, so the wallet folder is named the way the kernel sees it.
    expect(denied).toEqual(expect.arrayContaining(["/h/.ssh", "/h/.agenc", "/h/.codex", "/h/.config/AgenC",
      canonicalPath("/tmp/agenc-desktop-wallet-1"), "/h/.local/share/keyrings", "/h/.config/agenc-keys"]));
    expect(denied).not.toContain("/h/.claude");
    // The keychain files stay readable for Claude Code (its login lives there) and are denied to an agent whose does not.
    expect(denied).not.toContain("/h/Library/Keychains");
    expect(deniedPaths({ ...plan, harness: "grok" })).toEqual(expect.arrayContaining(["/h/Library/Keychains", canonicalPath("/Library/Keychains")]));
    expect(deniedPaths({ ...plan, harness: "codex" })).toEqual(expect.arrayContaining(["/h/.claude", "/h/.claude.json"]));
    expect(deniedPaths({ ...plan, harness: "codex" })).not.toContain("/h/.codex");
  });

  it("names every denied path with its links resolved, as macOS's sandbox matches them", () => {
    const root = realpathSync(temp());
    const real = join(root, "real-home"); mkdirSync(join(real, ".ssh", "inner"), { recursive: true });
    const link = join(root, "home-link"); symlinkSync(real, link);
    expect(canonicalPath(join(link, ".ssh"))).toBe(join(real, ".ssh"));
    expect(canonicalPath(join(link, "not-yet", "deeper"))).toBe(join(real, "not-yet", "deeper"));
    mkdirSync(join(real, "project"));
    const plan: ConfinementPlan = { harness: "codex", home: link, cwd: join(link, "project"), userDataPath: join(link, "ud"),
      controlSocketDir: root, walletSocketDir: join(link, "wallet"), configDir: root, tempDir: join(link, "tmp"), uid: 1000 };
    expect(deniedPaths(plan)).toEqual(expect.arrayContaining([join(real, ".ssh"), join(real, "wallet")]));
    expect(() => assertProjectAllowed({ ...plan, cwd: join(link, ".ssh", "inner") })).toThrow(/private files/);
    expect(seatbeltCommand(plan, { file: "/bin/codex", args: [] }, join(root, "p.sb")).files[0]!.content)
      .toContain(`(allow file-write* (subpath "${join(real, "project")}") (subpath "${join(real, ".codex")}") (subpath "${join(real, "Library", "Keychains")}") (subpath "${join(real, "tmp")}")`);
  });

  it("writes a macOS profile that denies each path and the wallet socket", () => {
    const plan: ConfinementPlan = { harness: "codex", home: "/Users/p", cwd: "/Users/p/proj", userDataPath: "/Users/p/Library/Application Support/AgenC",
      controlSocketDir: "/private/tmp/agenc-dc-1", walletSocketDir: "/var/folders/x/T/agenc-desktop-wallet-501", configDir: "/private/tmp/agenc-oa-1", uid: 501 };
    const command = seatbeltCommand(plan, { file: "/usr/local/bin/codex", args: ["-c", "a=1"] }, "/private/tmp/agenc-oa-1/agenc-outside-agent.sb");
    expect(command.file).toBe("/usr/bin/sandbox-exec");
    expect(command.args).toEqual(["-f", "/private/tmp/agenc-oa-1/agenc-outside-agent.sb", "/usr/local/bin/codex", "-c", "a=1"]);
    const profile = command.files[0]!.content;
    expect(profile).toContain('(deny file-read* file-write* (subpath "/Users/p/.ssh"))');
    expect(profile).toContain('(deny file-read* file-write* (subpath "/Users/p/Library/Application Support/AgenC"))');
    expect(profile).toContain('(deny file-read* file-write* (subpath "/Users/p/.claude"))');
    // On macOS /var is a link into /private, and the sandbox only matches the resolved form (an unresolved rule lets the
    // connection through, measured 2026-11-17).
    expect(profile).toContain(`(deny network-outbound (remote unix-socket (subpath "${canonicalPath("/var/folders/x/T/agenc-desktop-wallet-501")}")))`);
    // A file rule does not stop a connection: every denied place gets both, Core's daemon folders among them.
    expect(profile).toContain('(deny network-outbound (remote unix-socket (subpath "/Users/p/.agenc")))');
    expect(profile).toContain(`(deny network-outbound (remote unix-socket (subpath "${canonicalPath("/tmp/agenc-501")}")))`);
    expect(profile).toContain(`(deny file-read* file-write* (subpath "${canonicalPath("/tmp/agenc-501")}"))`);
    // Nor the person's ssh agent (found by its folder name) or tmux servers (which run what they are sent).
    expect(profile).toContain('(deny network-outbound (remote unix-socket (regex #"^/private/var/run/com\\.apple\\.launchd\\.[^/]+/Listeners$")))');
    expect(profile).toContain(`(deny network-outbound (remote unix-socket (subpath "${canonicalPath("/tmp/tmux-501")}")))`);
    // Codex's own sandbox cannot run inside this one: writes stay in the project, its own folder, the temporary
    // folders and the terminal devices, anywhere on the disk (not only in the home folder).
    expect(profile).toContain('(deny file-write* (subpath "/"))');
    expect(profile).toContain('(allow file-write* (subpath "/Users/p/proj") (subpath "/Users/p/.codex") (subpath ');
    expect(profile).toContain('(subpath "/private/tmp") (subpath "/dev"))');
    expect(profile.indexOf("(allow file-write*")).toBeLessThan(profile.indexOf('(deny file-read* file-write* (subpath "/Users/p/.ssh"))'));
    // Signals stay inside this sandbox (the later rule wins): the agent and what it started, nothing else, except
    // signal 0, which delivers nothing.
    expect(profile).toContain("(deny signal)\n(allow signal (target same-sandbox))\n");
    expect(profile).toContain("(allow signal (signal-number 0))\n");
    // Nor what another program was started with.
    expect(profile).toContain('(deny sysctl-read (sysctl-name-prefix "kern.procargs"))\n' +
      "(deny process-info-pidinfo)\n(allow process-info-pidinfo (target self) (target same-sandbox))\n");
    // No window or dialog: the window server, the system's alerts and Touch ID or password sheets are out of reach.
    expect(profile).toContain('(deny mach-lookup (global-name "com.apple.windowserver.active") (global-name "com.apple.windowserver") ' +
      '(global-name "com.apple.UNCUserNotification") (global-name "com.apple.UNCUserNotificationAgent") ' +
      '(global-name "com.apple.CoreAuthentication.agent") (global-name "com.apple.CoreAuthentication.agent.libxpc") ' +
      '(global-name "com.apple.CoreAuthentication.daemon") (global-name "com.apple.CoreAuthentication.daemon.libxpc"))');
    // No microphone and no camera, and other apps' preferences only where writes are open.
    for (const operation of ["device-microphone", "device-camera", "user-preference-write"]) expect(profile).toContain(`(if (defined? '${operation}) (deny ${operation}))\n`);
    expect(seatbeltCommand({ ...plan, harness: "claude-code" }, { file: "/usr/local/bin/claude", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content)
      .not.toContain("user-preference-write");
    // Nothing started outside the wall for it: LaunchServices opens nothing, and no Apple Event leaves.
    expect(profile).toContain("(deny lsopen)\n(deny appleevent-send)\n");
    expect(profile).toContain("(deny authorization-right-obtain)\n");
    // Codex keeps its login in the keychain when its settings say so; an agent that does not gets no securityd either.
    expect(profile).not.toContain('(global-name "com.apple.SecurityServer")');
    expect(seatbeltCommand({ ...plan, harness: "grok" }, { file: "/usr/local/bin/grok", args: [] }, "/private/tmp/agenc-oa-1/p.sb")
      .files[0]!.content).toContain('(deny mach-lookup (global-name "com.apple.SecurityServer"))');
  });

  it("keeps a Claude Code run that asks no one (bypass) to the project, its own folders and the temporary folders", () => {
    const plan: ConfinementPlan = { harness: "claude-code", home: "/Users/p", cwd: "/Users/p/proj", userDataPath: "/Users/p/Library/Application Support/AgenC",
      controlSocketDir: "/private/tmp/agenc-dc-1", walletSocketDir: "/var/folders/x/T/agenc-desktop-wallet-501", configDir: "/private/tmp/agenc-oa-1",
      tempDir: "/private/tmp/agenc-t", uid: 501 };
    // Asking before a command: its writes stay open, as before.
    const asking = seatbeltCommand(plan, { file: "/usr/local/bin/claude", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content;
    expect(asking).not.toContain('(deny file-write* (subpath "/"))');
    const bypass = seatbeltCommand({ ...plan, writes: "project" }, { file: "/usr/local/bin/claude", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content;
    expect(bypass).toContain('(deny file-write* (subpath "/"))');
    // Its config saves through ~/.claude.json.lock and ~/.claude.json.tmp.<pid>.<n>; its MCP logs and its own install.
    expect(bypass).toContain('(allow file-write* (subpath "/Users/p/proj") (subpath "/Users/p/.claude") (subpath "/Users/p/.claude.json") ' +
      '(subpath "/Users/p/.config/claude") (subpath "/Users/p/Library/Caches/claude-cli-nodejs") (subpath "/Users/p/.cache/claude") ' +
      '(subpath "/Users/p/.local/share/claude") (subpath "/Users/p/.local/state/claude") (prefix "/Users/p/.claude.json") ' +
      // 0.1.18: its sign-in lives in the login Keychain, so a renewed one is saved there (wallKeychain.test.ts runs it).
      '(subpath "/Users/p/Library/Keychains") (subpath "/private/tmp/agenc-t") (subpath "/private/tmp") (subpath "/dev"))');
    expect(bypass).toContain('(deny file-read* file-write* (subpath "/Users/p/.codex"))');
    // The same wall on Linux: the root read-only, the project and its existing own folders writable.
    const exists = (path: string) => [ "/home/p/.claude", "/home/p/.claude.json", "/home/p/.cache/claude"].includes(path) ? (path.endsWith(".json") ? "file" as const : "dir" as const) : null;
    const linux = { ...plan, home: "/home/p", cwd: "/home/p/proj", userDataPath: "/home/p/.config/AgenC", uid: 1000 };
    const open = bubblewrapCommand(linux, { file: "/usr/bin/claude", args: [] }, { exists }).args;
    expect(open.slice(3, 6)).toEqual(["--bind", "/", "/"]);
    const walled = bubblewrapCommand({ ...linux, writes: "project" }, { file: "/usr/bin/claude", args: [] }, { exists }).args.join(" ");
    expect(walled).toContain("--ro-bind / /");
    for (const path of ["/home/p/proj", "/home/p/.claude", "/home/p/.claude.json", "/home/p/.cache/claude"]) expect(walled).toContain(`--bind ${path} ${path}`);
    expect(walled).not.toContain("/home/p/.local/share/claude");
  });

  it("starts a Claude Code chat in bypass inside the project-only wall, and every other mode inside its usual one", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const profiles: string[] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (_file, args) => { profiles.push(readFileSync(args[args.indexOf("-f") + 1]!, "utf8")); return new FakeProcess(); } });
    for (const permissionMode of ["default", "acceptEdits", "plan", "bypassPermissions"] as const) {
      const chat = await launcher.spawnChat({ harness: "claude-code", cwd: project, permissionMode });
      expect(chat.confinement).toBe("sandbox-exec");
    }
    expect(profiles.map(profile => profile.includes('(deny file-write* (subpath "/"))'))).toEqual([false, false, false, true]);
    expect(profiles[3]).toContain(`(allow file-write* (subpath "${realpathSync(project)}")`);
    // Codex keeps its project-only wall in every mode.
    await launcher.spawnChat({ harness: "codex", cwd: project });
    expect(profiles[4]).toContain('(deny file-write* (subpath "/"))');
    // Every wall keeps signals inside its own sandbox, whatever the mode.
    expect(profiles.every(profile => profile.includes("(allow signal (target same-sandbox))"))).toBe(true);
    launcher.dispose();
  });

  it("binds each chat's Market tools to that Desktop chat, so its cards are drawn in it", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const chatSessions: Array<string | undefined> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin", chatSessions,
      spawnPiped: () => new FakeProcess() });
    await launcher.spawnChat({ harness: "claude-code", cwd: project, chat: "chat-claude" });
    await launcher.spawnChat({ harness: "codex", cwd: project, chat: "chat-codex" });
    await launcher.spawnChat({ harness: "codex", cwd: project });
    expect(chatSessions).toEqual(["chat-claude", "chat-codex", undefined]);
    launcher.dispose();
  });

  it("names Desktop's Claude Code servers anew for every chat launch, so a project's .mcp.json cannot take the name", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const configs: Array<{ mcpServers: Record<string, unknown> }> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (_file, args) => {
        const config = args.find(arg => arg.endsWith("agenc-market-mcp.json"));
        if (config !== undefined) configs.push(JSON.parse(readFileSync(config, "utf8")));
        return new FakeProcess();
      } });
    const first = await launcher.spawnChat({ harness: "claude-code", cwd: project, chat: "chat-claude" });
    const second = await launcher.spawnChat({ harness: "claude-code", cwd: project, chat: "chat-claude" });
    const codex = await launcher.spawnChat({ harness: "codex", cwd: project });
    launcher.dispose();
    expect(first.marketServerName).toMatch(/^agenc_market_[0-9a-f]{16}$/);
    expect(second.marketServerName).toMatch(/^agenc_market_[0-9a-f]{16}$/);
    expect(second.marketServerName).not.toBe(first.marketServerName);
    expect(Object.keys(configs[0]!.mcpServers)).toEqual([first.marketServerName]);
    expect(Object.keys(configs[1]!.mcpServers)).toEqual([second.marketServerName]);
    expect(codex.marketServerName).toBeUndefined();
  });

  it("lets a Codex chat run only Desktop's Market tools on Desktop's own server without Codex's ask, so the Market card is the one approval", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const argv: string[][] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (_file, args) => { argv.push([...args]); return new FakeProcess(); } });
    await launcher.spawnChat({ harness: "codex", cwd: project, chat: "chat-codex" });
    launcher.dispose();
    const settings = argv[0]!.filter((_arg, index, all) => all[index - 1] === "-c");
    const approvals = settings.filter(setting => setting.includes("approval_mode"));
    expect(approvals).toContain('mcp_servers.agenc_market.tools.market_post.approval_mode="approve"');
    expect(approvals).toContain('mcp_servers.agenc_market.tools.market_find.approval_mode="approve"');
    // The two that can send the agent's words to other people are asked for, call by call (marketToolAsk.ts).
    for (const tool of ["market_job", "market_inquiry"]) expect(approvals).toContain(`mcp_servers.agenc_market.tools.${tool}.approval_mode="prompt"`);
    // Only the tools with a question of their own, only on the server whose command this same launch sets: no other server, no command or file ask.
    for (const setting of approvals) expect(setting).toMatch(/^mcp_servers\.agenc_market\.tools\.(?:market_[a-z_]+|desktop_messages_(?:send|receive))\.approval_mode="(?:approve|prompt)"$/);
    expect(settings).toContain(`mcp_servers.agenc_market.command="${BRIDGE.command}"`);
    expect(settings.some(setting => /approval_policy|sandbox_mode|default_tools_approval_mode/.test(setting))).toBe(false);
  });

  it("points Claude Code's permission prompt at the permission server this launch named", () => {
    const names = chatServerNames(() => "0011223344556677");
    expect(names).toEqual({ market: "agenc_market_0011223344556677", permission: "agenc_desktop_0011223344556677" });
    const launch = buildHarnessLaunch("claude-code", { cliPath: "/usr/bin/claude", bridge: BRIDGE, configDir: "/tmp/x", instructions: "i",
      permissionPrompt: true, serverNames: names });
    expect(launch.args.slice(4, 6)).toEqual(["--permission-prompt-tool", "mcp__agenc_desktop_0011223344556677__permission_prompt"]);
    expect(Object.keys(JSON.parse(launch.files[0]!.content).mcpServers)).toEqual([names.market, names.permission]);
  });

  it("starts Claude Code with its own command sandbox off only inside Desktop's wall", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const started: string[][] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (_file, args) => { started.push([...args]); return new FakeProcess(); } });
    await launcher.spawnChat({ harness: "claude-code", cwd: project });
    launcher.dispose();
    expect(started[0]!.slice(-2)).toEqual(["--settings", "{\"sandbox\":{\"enabled\":false}}"]);
  });

  it("gives every Linux launch without a terminal tab a session of its own, and a tab keeps its terminal", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const tabs: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = [];
    const chats: string[][] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: tabs, revoked: [],
      spawnPiped: (_file, args) => { chats.push([...args]); return new FakeProcess(); } });
    await launcher.spawnChat({ harness: "claude-code", cwd: project });
    await launcher.spawnChat({ harness: "codex", cwd: project });
    await launcher.launch({ harness: "codex", windowId: 1, cwd: project });
    await launcher.openConversation({ harness: "claude-code", windowId: 1, cwd: project, login: builtinLogin("claude-code")!, onEnd: () => {} });
    launcher.dispose();
    expect(chats.map(args => args.indexOf("--new-session") >= 0 && args.indexOf("--new-session") < args.indexOf("--"))).toEqual([true, true]);
    expect(tabs.map(tab => tab.program.args.includes("--new-session"))).toEqual([false, false]);
    // The default holds for the checks that call bubblewrapCommand themselves (sign-in, plan windows).
    const plan: ConfinementPlan = { harness: "codex", home, cwd: project, userDataPath: join(home, "ud"),
      walletSocketDir: join(home, "w"), configDir: join(home, "c"), uid: 1000 };
    expect(bubblewrapCommand(plan, { file: "/usr/bin/codex", args: [] }).args).toContain("--new-session");
    expect(bubblewrapCommand(plan, { file: "/usr/bin/codex", args: [] }, { terminal: true }).args).not.toContain("--new-session");
  });

  it("tells Market where each launch uses it from: a chat here, or a terminal tab", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const places: Array<[string, string]> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], places,
      spawnPiped: () => new FakeProcess() });
    await launcher.spawnChat({ harness: "claude-code", cwd: project });
    await launcher.launch({ harness: "claude-code", windowId: 1, cwd: project });
    await launcher.spawnChat({ harness: "codex", cwd: project });
    // A login opens no Market at all.
    await launcher.openConversation({ harness: "codex", windowId: 1, cwd: project, login: builtinLogin("codex")!, onEnd: () => {} });
    launcher.dispose();
    expect(places).toEqual([["claude-code", "chat"], ["claude-code", "terminal"], ["codex", "chat"]]);
  });

  it("starts Gemini CLI's ACP mode with the switch the installed version takes", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const started: string[][] = [];
    for (const version of ["0.29.3", "0.68.0"]) {
      const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], version,
        spawnPiped: (_file, args) => { started.push([...args]); return new FakeProcess(); } });
      await launcher.spawnChat({ harness: "gemini", cwd: project });
      launcher.dispose();
    }
    // Gemini CLI 0.29.3 (this Mac) knows only --experimental-acp and stops with its usage text on --acp.
    expect(started.map(args => args.slice(args.indexOf("/usr/bin/gemini") + 1))).toEqual([["--experimental-acp"], ["--acp"]]);
  });

  it("starts Antigravity CLI on Bypass with its own option and Grok Build plainly, inside the same project-only wall", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const started: Array<{ args: string[]; profile: string }> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (_file, args) => { started.push({ args: [...args], profile: readFileSync(args[args.indexOf("-f") + 1]!, "utf8") }); return new FakeProcess(); } });
    // Hermes Agent is left out: Desktop refuses to start it, since its own service runs outside the wall.
    const runs = [["grok", "default"], ["grok", "bypassPermissions"], ["antigravity", "default"], ["antigravity", "bypassPermissions"],
      ["opencode", "bypassPermissions"]] as const;
    for (const [harness, permissionMode] of runs) {
      const chat = await launcher.spawnChat({ harness, cwd: project, permissionMode });
      expect(chat.confinement).toBe("sandbox-exec");
    }
    launcher.dispose();
    const cli = (args: string[]) => { const at = args.findIndex(arg => /^\/usr\/bin\/(grok|agy|opencode)$/.test(arg)); return args.slice(at + 1); };
    expect(started.map(run => cli(run.args))).toEqual([
      // Grok Build gets the choice in its sessions (`_meta.yoloMode`), never on its command line.
      ["agent", "--no-leader", "stdio"], ["agent", "--no-leader", "stdio"], ["acp"], ["acp", "--dangerously-skip-permissions"], ["acp"],
    ]);
    // Desktop's wall is around every choice: writes only in the project, its own folders and the temporary ones.
    for (const run of started) {
      expect(run.profile).toContain('(deny file-write* (subpath "/"))');
      expect(run.profile).toContain(`(subpath "${realpathSync(project)}")`);
    }
  });
});

/** Desktop's Hermes homes as the launcher sees them, with the gateway's socket opened by hand. */
function fakePrivateHermes(home: string) {
  const fake = {
    ready: false,
    ended: [] as string[],
    readiness: (): ReturnType<PrivateHermes["readiness"]> => ({ ok: true, model: { provider: "deepseek", model: "deepseek-v4-pro" } }),
    keyEnv: (): ReturnType<PrivateHermes["keyEnv"]> => ({ ok: true, env: { DEEPSEEK_API_KEY: "deepseek-key" } }),
    prepareHome: () => home,
    wall: (at: string) => ({ home: at, runtime: `${at}-run`, installRead: ["/opt/hermes-install"],
      installLocks: ["^/opt/hermes-install/[0-9a-f]+/\\.install\\.lock$"] }),
    endRun: (at: string) => { fake.ended.push(at); },
    gatewayReady: () => fake.ready,
    removeHome: () => {},
  };
  return fake;
}

function fakeLauncher(options: { home: string; userData: string; started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }>;
  revoked: string[]; failStart?: boolean; platform?: NodeJS.Platform; version?: string;
  proof?: (allowed: (() => boolean) | undefined) => void;
  wall?: { walletSocketDir: string; extraDenied: string[]; uid: number };
  unconfinedForTests?: boolean;
  privateHermes?: ReturnType<typeof fakePrivateHermes>;
  shell?: SellerEnv;
  baseEnv?: Record<string, string>;
  /** Antigravity's Gemini API key source; null: none given. Default: a saved key. */
  geminiKey?: GeminiKeySource | null;
  /** Each Market connection asked for: the harness and the place it is used from. */
  places?: Array<[string, string]>;
  /** The Desktop chat each Market binding was made for. */
  chatSessions?: Array<string | undefined>;
  spawnPiped?: (file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }) => AgentProcess }) {
  const socketDir = temp();
  return new OutsideAgentLauncher({
    marketOnlyBinding: ({ label, chatSession, canShare }) => (options.proof?.(canShare), options.chatSessions?.push(chatSession), { socketPath: join(socketDir, "control.sock"), endpoint: "http://127.0.0.1:43117/mcp", token: TOKEN,
      revoke: () => { options.revoked.push(label); } }),
    ...(options.spawnPiped ? { spawnPiped: options.spawnPiped } : {}),
    harnessConnection: (harness, place) => {
      options.places?.push([harness, place]);
      return async () => { throw new Error("not used"); };
    },
    startProgram: (_windowId, cwd, program, onEnd) => {
      if (options.failStart) throw new Error("pty failed");
      options.started.push({ program, onEnd, cwd });
      return { id: "t1", windowId: 1, ownerSessionId: null, cwd, state: "running", cursor: 0 };
    },
    detect: async (id) => ({ id, label: HARNESSES[id].label, installed: true, path: `/usr/bin/${HARNESSES[id].binary}`, version: options.version ?? "1" }),
    bridge: () => BRIDGE,
    instructions: "Market instructions.",
    baseEnv: chat => {
      const base = options.baseEnv ?? { PATH: "/usr/bin:/bin", HOME: options.home, AGENC_HOME: join(options.home, ".agenc") };
      return options.shell ? withDshEnvironment(base, options.shell, chat === "dsh") : base;
    },
    ...(options.privateHermes ? { privateHermes: options.privateHermes, hermesGatewayTimeoutMs: 2_000 } : {}),
    ...(options.geminiKey === null ? {} : { geminiKey: options.geminiKey ?? savedGeminiKey("saved-gemini-key") }),
    home: options.home, userDataPath: options.userData, walletSocketDir: "/tmp/agenc-desktop-wallet-test",
    tmpRoot: tmpdir(), platform: options.platform ?? "linux", uid: 1000,
    ...options.wall,
    ...(options.unconfinedForTests ? { unconfinedForTests: true } : {}),
    // The tool's presence is the host's business; these tests are about the launch itself.
    confinementToolForTests: platform => confinementAvailable(platform, () => true),
  });
}

describe("OutsideAgentLauncher", () => {
  it.each([
    ["claude-code", ["auth", "login"]], ["codex", ["login"]], ["gemini", []], ["grok", ["login"]],
    ["antigravity", ["acp", "--login"]], ["opencode", ["auth", "login"]], ["hermes", ["acp", "--setup"]],
  ] as const)("opens %s's own login inside its wall without attaching Market", async (harness, args) => {
    const home = temp(); const cwd = join(home, "project"); mkdirSync(cwd);
    const started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = [];
    const revoked: string[] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "profile"), started, revoked });
    const login = builtinLogin(harness)!;
    const onEnd = vi.fn();
    await launcher.openConversation({ harness, windowId: 1, cwd, login, onEnd });
    const { program } = started[0]!;
    expect(program.file).toBe("/usr/bin/bwrap");
    expect(program.args.slice(program.args.indexOf("--") + 1)).toEqual(walledProgram(`/usr/bin/${HARNESSES[harness].binary}`, ...args));
    expect(program.env[BRIDGE_TOKEN_ENV]).toBeUndefined();
    expect(program.args.join(" ")).not.toContain("control.sock");
    started[0]!.onEnd();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(revoked).toEqual([]);
  });

  it("starts a Hermes Agent chat from a home of Desktop's own: its gateway first in the same wall, then its viewer", async () => {
    const home = temp(); const cwd = join(home, "project"); mkdirSync(cwd);
    const hermesHome = join(home, "ud-hermes", "oa-chat-1"); mkdirSync(hermesHome, { recursive: true });
    const runs: Array<{ file: string; args: readonly string[]; env: Record<string, string>; process: FakeProcess }> = [];
    const hermes = fakePrivateHermes(hermesHome);
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin", privateHermes: hermes,
      // Made-up values: another provider's key, a bot's token and the person's own Hermes setting must not reach it.
      baseEnv: { PATH: "/usr/bin:/bin", HOME: home, OPENROUTER_API_KEY: "other-provider", TELEGRAM_BOT_TOKEN: "a-bot", HERMES_HOME: "/elsewhere" },
      spawnPiped: (file, args, options) => {
        const process = new FakeProcess();
        runs.push({ file, args, env: options.env, process });
        // The gateway opens its control socket a moment after it starts.
        if (runs.length === 1) setTimeout(() => { hermes.ready = true; }, 20);
        return process;
      } });
    const chat = await launcher.spawnChat({ harness: "hermes", cwd, chat: "oa-chat-1" });
    expect(chat.confinement).toBe("sandbox-exec");
    expect(runs).toHaveLength(2);
    const [gateway, viewer] = runs as [typeof runs[0], typeof runs[0]];
    // One wall for both; the gateway under the shell that ends it when Desktop's end of its input closes.
    expect(gateway.file).toBe("/usr/bin/sandbox-exec");
    expect(gateway.args.slice(2)).toEqual(["/bin/sh", "-c", HERMES_GATEWAY_SCRIPT, "/usr/bin/hermes"]);
    expect(viewer.args.slice(2)).toEqual(["/usr/bin/hermes", "acp"]);
    expect(viewer.args[1]).toBe(gateway.args[1]);
    const profile = readFileSync(gateway.args[1]!, "utf8");
    expect(profile).toContain(`(allow file-read* file-write* (subpath "${canonicalPath(hermesHome)}") (subpath "${canonicalPath(`${hermesHome}-run`)}"))`);
    expect(profile).toContain(`(deny file-read* file-write* (subpath "${canonicalPath(join(home, ".hermes"))}"))`);
    // The person's own Hermes is in no list of what is open again.
    expect(profile.split("\n").filter(line => line.startsWith("(allow") && line.includes(`(subpath "${canonicalPath(join(home, ".hermes"))}")`))).toEqual([]);
    for (const run of runs) {
      expect(run.env).toMatchObject({ HERMES_HOME: hermesHome, HERMES_GATEWAY_LOCK_DIR: join(hermesHome, "locks"),
        XDG_RUNTIME_DIR: `${hermesHome}-run`, HERMES_DISABLE_LAZY_INSTALLS: "1", DEEPSEEK_API_KEY: "deepseek-key" });
      expect(Object.keys(run.env)).not.toEqual(expect.arrayContaining(["OPENROUTER_API_KEY"]));
      expect(Object.keys(run.env)).not.toEqual(expect.arrayContaining(["TELEGRAM_BOT_TOKEN"]));
    }
    expect(hermes.ended).toEqual([]);
    // The chat ends: its gateway stops with it, and the key Hermes kept in its home goes.
    viewer.process.exit(0);
    expect(gateway.process.signals).toContain("SIGTERM");
    expect(gateway.process.inputClosed).toBe(true);
    expect(hermes.ended).toContain(hermesHome);
  });

  it("offers Antigravity CLI only with a Gemini API key, says why without one, and hands agy the key as GEMINI_API_KEY", async () => {
    const home = temp(); const cwd = join(home, "project"); mkdirSync(cwd);
    const started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = [];
    const spawned: Array<Record<string, string>> = [];
    const make = (geminiKey: GeminiKeySource | null) => fakeLauncher({ home, userData: join(home, "ud"), started, revoked: [], platform: "darwin", geminiKey,
      spawnPiped: (_file, _args, { env }) => { spawned.push(env); return new FakeProcess(); } });
    // No key anywhere (a Google sign-in alone may be a consumer plan): not offered, in the Agent list's words.
    for (const none of [null, savedGeminiKey(null), savedGeminiKey(null, { GEMINI_API_KEY: "  " })]) {
      const launcher = make(none);
      expect(launcher.unavailable("antigravity")).toBe(ANTIGRAVITY_NEEDS_KEY);
      await expect(launcher.spawnChat({ harness: "antigravity", cwd })).rejects.toThrow(ANTIGRAVITY_NEEDS_KEY);
      await expect(launcher.launch({ harness: "antigravity", windowId: 1, cwd })).rejects.toThrow(ANTIGRAVITY_NEEDS_KEY);
      await expect(launcher.openConversation({ harness: "antigravity", windowId: 1, cwd, login: builtinLogin("antigravity")!, onEnd: () => {} }))
        .rejects.toThrow(ANTIGRAVITY_NEEDS_KEY);
      launcher.dispose();
    }
    expect(spawned).toEqual([]);
    expect(started).toEqual([]);
    expect(ANTIGRAVITY_NEEDS_KEY).toBe("Antigravity needs a Gemini API key in Settings > Providers.");
    // The key saved in Settings > Providers: offered, and agy gets it.
    const saved = make(savedGeminiKey("saved-gemini-key"));
    expect(saved.unavailable("antigravity")).toBeUndefined();
    expect(saved.unavailable("grok")).toBeUndefined();
    await saved.spawnChat({ harness: "antigravity", cwd });
    expect(spawned.at(-1)?.GEMINI_API_KEY).toBe("saved-gemini-key");
    await saved.launch({ harness: "antigravity", windowId: 1, cwd });
    expect(started.at(-1)?.program.env.GEMINI_API_KEY).toBe("saved-gemini-key");
    // Other agents never get Desktop's saved Gemini key.
    await saved.spawnChat({ harness: "opencode", cwd });
    expect(spawned.at(-1)?.GEMINI_API_KEY).toBeUndefined();
    saved.dispose();
    // A key only in Desktop's own environment also counts.
    const own = make(savedGeminiKey(null, { GEMINI_API_KEY: "env-gemini-key" }));
    expect(own.unavailable("antigravity")).toBeUndefined();
    await own.spawnChat({ harness: "antigravity", cwd });
    expect(spawned.at(-1)?.GEMINI_API_KEY).toBe("env-gemini-key");
    own.dispose();
  });

  it("starts no Hermes Agent chat that cannot run, says why in the Agent list's words, and never opens its own screen", async () => {
    const home = temp(); const cwd = join(home, "project"); mkdirSync(cwd);
    const hermesHome = join(home, "ud-hermes", "oa-chat-2"); mkdirSync(hermesHome, { recursive: true });
    const started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = [];
    const spawned: FakeProcess[] = [];
    const hermes = fakePrivateHermes(hermesHome);
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started, revoked: [], platform: "darwin", privateHermes: hermes,
      spawnPiped: () => { const process = new FakeProcess(); spawned.push(process); return process; } });
    const missing = "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers.";
    hermes.readiness = () => ({ ok: false, reason: missing });
    expect(launcher.unavailable("hermes")).toBe(missing);
    expect(launcher.unavailable("grok")).toBeUndefined();
    await expect(launcher.spawnChat({ harness: "hermes", cwd, chat: "oa-chat-2" })).rejects.toThrow(missing);
    // Ready by name, but the saved key could not be read when the chat started: the key plan's own reason.
    hermes.readiness = () => ({ ok: true, model: { provider: "deepseek", model: "deepseek-v4-pro" } });
    const unread = "Hermes Agent has no Anthropic key Desktop can use. Set it up in Hermes, or add an Anthropic key in Settings > Providers.";
    hermes.keyEnv = () => ({ ok: false, reason: unread });
    await expect(launcher.spawnChat({ harness: "hermes", cwd, chat: "oa-chat-2" })).rejects.toThrow(unread);
    expect(spawned).toEqual([]);
    // A gateway that stops before its socket opens: no viewer, and the reason in plain words.
    hermes.keyEnv = () => ({ ok: true, env: { DEEPSEEK_API_KEY: "deepseek-key" } });
    const quitting = fakeLauncher({ home, userData: join(home, "ud"), started, revoked: [], platform: "darwin", privateHermes: hermes,
      spawnPiped: () => { const process = new FakeProcess(); spawned.push(process); setTimeout(() => process.exit(1), 10); return process; } });
    await expect(quitting.spawnChat({ harness: "hermes", cwd, chat: "oa-chat-2" })).rejects.toThrow("Hermes Agent's service could not start.");
    expect(spawned).toHaveLength(1);
    expect(hermes.ended).toContain(hermesHome);
    // Its own conversation screen would run in the person's own gateway; its own setup in a terminal tab runs no chat.
    await expect(launcher.openConversation({ harness: "hermes", windowId: 1, cwd, agentSessionId: "hermes-session-1", onEnd: () => {} }))
      .rejects.toThrow("Hermes Agent's own screen does not open from Desktop. Use it in your own terminal.");
    expect(started).toEqual([]);
    await launcher.openConversation({ harness: "hermes", windowId: 1, cwd, login: builtinLogin("hermes")!, onEnd: () => {} });
    expect(started).toHaveLength(1);
  });

  it("refuses the person's own Hermes gateway socket in the wall, on macOS by rule and on Linux by covering it", () => {
    const plan: ConfinementPlan = { harness: "hermes", home: "/Users/p", cwd: "/Users/p/proj", userDataPath: "/Users/p/ud",
      controlSocketDir: "/private/tmp/agenc-dc-1", walletSocketDir: "/private/tmp/w", configDir: "/private/tmp/agenc-oa-1", uid: 501 };
    expect(seatbeltCommand(plan, { file: "/usr/bin/hermes", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content)
      .toContain('(deny network-outbound (remote unix-socket (literal "/Users/p/.hermes/gateway.sock")))');
    const linux = { ...plan, home: "/home/p", cwd: "/home/p/proj", userDataPath: "/home/p/ud" };
    const args = bubblewrapCommand(linux, { file: "/usr/bin/hermes", args: [] },
      { exists: path => path === "/home/p/.hermes" ? "dir" : path === "/home/p/.hermes/gateway.sock" ? "file" : null }).args.join(" ");
    expect(args.indexOf("--ro-bind /dev/null /home/p/.hermes/gateway.sock")).toBeGreaterThan(args.indexOf("--bind /home/p/.hermes /home/p/.hermes"));
  });

  it("starts Grok Build as a local agent and walls it off a leader of the person's, which would run its tools outside", () => {
    // `grok agent --help`: --no-leader starts a new agent even when its config turns leader mode on.
    expect(chatArgs("grok")).toEqual(["agent", "--no-leader", "stdio"]);
    const plan: ConfinementPlan = { harness: "grok", home: "/Users/p", cwd: "/Users/p/proj", userDataPath: "/Users/p/ud",
      controlSocketDir: "/private/tmp/agenc-dc-1", walletSocketDir: "/private/tmp/w", configDir: "/private/tmp/agenc-oa-1", uid: 501 };
    expect(seatbeltCommand(plan, { file: "/usr/bin/grok", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content)
      .toContain('(deny network-outbound (remote unix-socket (literal "/Users/p/.grok/leader.sock")))');
    const linux = { ...plan, home: "/home/p", cwd: "/home/p/proj", userDataPath: "/home/p/ud" };
    const args = bubblewrapCommand(linux, { file: "/usr/bin/grok", args: [] },
      { exists: path => path === "/home/p/.grok" ? "dir" : path === "/home/p/.grok/leader.sock" ? "file" : null, scope: null }).args.join(" ");
    expect(args.indexOf("--ro-bind /dev/null /home/p/.grok/leader.sock")).toBeGreaterThan(args.indexOf("--bind /home/p/.grok /home/p/.grok"));
  });

  it("uses an ACP terminal method only when the registered command can accept its options safely", () => {
    const login = { args: ["--login", "example"], env: { ACP_AUTH_METHOD_ID: "example" } };
    expect(acpTerminalLogin([{ id: "unavailable" }, { id: "example", type: "terminal", ...login }])).toEqual(login);
    expect(acpTerminalLogin([{ id: "example", type: "agent" }])).toBeUndefined();
    expect(acpTerminalLogin([{ id: "bad", type: "terminal", args: [42] }])).toBeUndefined();
    expect(acpTerminalLogin([{ id: "bad", type: "terminal", env: { HOME: "/home/other" } }])).toBeUndefined();
    expect(builtinLogin("pi")).toBeUndefined();
  });

  it("keeps worktree sources, metadata and destinations outside private paths", () => {
    const home = temp();
    const profile = join(home, "profile");
    mkdirSync(profile);
    const link = join(home, "profile-link");
    symlinkSync(profile, link);
    const launcher = fakeLauncher({ home, userData: profile, started: [], revoked: [] });
    for (const folder of [profile, home, join(profile, "worktrees"), join(link, "metadata")]) {
      expect(() => launcher.checkWorktreePath("codex", folder)).toThrow("private agent folders");
    }
    expect(() => launcher.checkWorktreePath("codex", join(home, "profile-worktrees", "feature"))).not.toThrow();
  });

  it("keeps the bearer out of argv and files, in a 0700 folder with 0600 files, removed when the tab ends", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = []; const revoked: string[] = [];
    const launcher = fakeLauncher({ home, userData: join(home, ".config", "AgenC"), started, revoked });
    const result = await launcher.launch({ harness: "claude-code", windowId: 1, cwd: project });
    expect(result.confinement).toBe("bubblewrap");
    const { program } = started[0]!;
    expect(program.file).toBe("/usr/bin/bwrap");
    expect(program.title).toBe("Claude Code");
    expect(JSON.stringify(program.args)).not.toContain(TOKEN);
    expect(program.env[BRIDGE_TOKEN_ENV]).toBe(TOKEN);
    expect(program.env.AGENC_HOME).toBeUndefined();
    const configPath = program.args[program.args.indexOf("--mcp-config") + 1]!;
    const configDir = join(configPath, "..");
    expect(statSync(configDir).mode & 0o777).toBe(0o700);
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(configPath, "utf8")).not.toContain(TOKEN);
    expect(configDir.startsWith(project)).toBe(false);
    // Its own tmux and screen servers go in that folder: the wall refuses the person's.
    expect(program.env.TMUX_TMPDIR).toBe(configDir);
    expect(program.env.SCREENDIR).toBe(configDir);
    expect(program.env.PM2_HOME).toBe(join(configDir, "pm2"));
    expect(launcher.liveCount).toBe(1);
    started[0]!.onEnd();
    started[0]!.onEnd();
    expect(revoked).toEqual(["claude-code"]);
    expect(existsSync(configDir)).toBe(false);
    expect(launcher.liveCount).toBe(0);
  });

  it("revokes and cleans up when the tab cannot start, and on dispose", async () => {
    const home = temp(); const project = join(home, "p"); mkdirSync(project);
    const revoked: string[] = [];
    await expect(fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked, failStart: true })
      .launch({ harness: "codex", windowId: 1, cwd: project })).rejects.toThrow("pty failed");
    expect(revoked).toEqual(["codex"]);
    const started: Array<{ program: TerminalProgram; onEnd: () => void; cwd: string }> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started, revoked: [] });
    await launcher.launch({ harness: "codex", windowId: 1, cwd: project });
    await launcher.launch({ harness: "claude-code", windowId: 1, cwd: project });
    expect(launcher.liveCount).toBe(2);
    launcher.dispose();
    expect(launcher.liveCount).toBe(0);
  });

  it("refuses the whole computer or the temporary folder as a project, which would undo the wall's fresh ones", () => {
    // A real temporary home: on macOS /home is an automount point, where each path lookup waits on the automounter.
    const home = temp();
    const plan: ConfinementPlan = { harness: "codex", home, cwd: join(home, "proj"), userDataPath: join(home, "ud"),
      walletSocketDir: join(home, "ud", "w"), configDir: "/tmp/agenc-oa-1", uid: 1000 };
    for (const cwd of ["/", "/tmp", "/run", "/run/user/1000"]) {
      expect(() => assertProjectAllowed({ ...plan, cwd })).toThrow("temporary files");
    }
    expect(() => assertProjectAllowed({ ...plan, cwd: "/tmp/agenc-wall-test-project" })).not.toThrow();
    expect(() => assertProjectAllowed({ ...plan, cwd: home })).not.toThrow();
  });

  it("gives a nonstandard temporary folder its own mount before restoring the project and bridge", () => {
    const root = realpathSync(temp());
    const scratch = temp(root);
    const link = join(root, "scratch-link");
    symlinkSync(scratch, link, "dir");
    const plan: ConfinementPlan = { harness: "claude-code", home: root, cwd: temp(scratch), tempDir: link,
      userDataPath: join(root, "ud"), walletSocketDir: temp(scratch), controlSocketDir: temp(scratch),
      configDir: temp(scratch), uid: 1000 };
    const command = bubblewrapCommand(plan, { file: "/bin/true", args: [] }, { scope: null, devices: () => [], runEntries: () => [] });
    const args = command.args.join(" ") + " ";
    expect(args).toContain("--tmpfs /tmp ");
    const mount = args.indexOf(`--tmpfs ${scratch} `);
    expect(mount).toBeGreaterThan(args.indexOf("--bind / / "));
    for (const dir of [plan.cwd, plan.configDir]) {
      expect(args.indexOf(`--bind ${dir} ${dir} `)).toBeGreaterThan(mount);
    }
    expect(args.indexOf(`--ro-bind ${plan.controlSocketDir} ${plan.controlSocketDir} `)).toBeGreaterThan(mount);
    expect(args).not.toContain(`--bind ${scratch} `);
    expect(args).not.toContain(`--bind ${plan.walletSocketDir} `);
    if (process.platform === "linux") expect(() => assertProjectAllowed({ ...plan, cwd: scratch })).toThrow("temporary files");
  });

  it("keeps a temporary folder private even inside a writable project", () => {
    const root = realpathSync(temp());
    const project = temp(root);
    const scratch = temp(project);
    const plan: ConfinementPlan = { harness: "codex", home: root, cwd: project, tempDir: scratch,
      userDataPath: join(root, "ud"), walletSocketDir: temp(scratch), configDir: temp(scratch), uid: 1000 };
    expect(() => assertProjectAllowed(plan)).not.toThrow();
    const command = bubblewrapCommand(plan, { file: "/bin/true", args: [] }, { scope: null, devices: () => [], runEntries: () => [] });
    const args = command.args.join(" ") + " ";
    const projectBind = args.indexOf(`--bind ${project} ${project} `);
    expect(projectBind).toBeGreaterThan(0);
    expect(args.indexOf(`--tmpfs ${scratch} `)).toBeGreaterThan(projectBind);
  });

  it("refuses a project inside a private folder", async () => {
    const home = temp(); const project = join(home, ".ssh", "inner"); mkdirSync(project, { recursive: true });
    const revoked: string[] = [];
    await expect(fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked })
      .launch({ harness: "codex", windowId: 1, cwd: project })).rejects.toThrow(/private files/);
    expect(revoked).toEqual(["codex"]);
  });

  it("writes private files only fresh", () => {
    const dir = temp();
    writePrivate(join(dir, "a"), "x");
    expect(() => writePrivate(join(dir, "a"), "y")).toThrow();
  });
});

// A real bubblewrap run against a fake home folder (never the real one's private files).
const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;

describe.skipIf(!canBwrap)("bubblewrap confinement (Linux)", () => {
  it("hides private folders, the wallet socket folder, /tmp, the keyring bus and other processes; keeps the project and the bridge's socket", () => {
    const root = temp(join(import.meta.dirname, "..", "..", "..", "tmp"));
    const home = join(root, "home"); const project = join(home, "project");
    for (const dir of [".ssh", ".agenc", ".codex", ".claude", "ud/wallet", "project"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, ".ssh", "id_fixture"), "SSH-FIXTURE");
    writeFileSync(join(home, ".agenc", "core"), "CORE-FIXTURE");
    writeFileSync(join(home, ".codex", "auth"), "CODEX-FIXTURE");
    writeFileSync(join(home, ".claude", "mine"), "CLAUDE-OWN");
    writeFileSync(join(home, "ud", "wallet", "store"), "WALLET-FIXTURE");
    writeFileSync(join(project, "readme"), "PROJECT-OK");
    const wallet = temp(); writeFileSync(join(wallet, "w.sock"), "WALLET-SOCKET");
    const control = temp(); writeFileSync(join(control, "control.sock"), "CONTROL-OK");
    const config = temp(); writeFileSync(join(config, "c.json"), "CONFIG-OK");
    const other = temp(); writeFileSync(join(other, "x"), "OTHER-TMP");
    const plan: ConfinementPlan = { harness: "claude-code", home, cwd: project, userDataPath: join(home, "ud"),
      controlSocketDir: control, walletSocketDir: wallet, configDir: config, uid: process.getuid!() };
    const script = [
      `cat ${home}/.ssh/id_fixture ${home}/.agenc/core ${home}/.codex/auth ${home}/ud/wallet/store ${wallet}/w.sock ${other}/x 2>/dev/null`,
      `cat ${home}/.claude/mine ./readme ${control}/control.sock ${config}/c.json`,
      `ls /run/user/${process.getuid!()} | wc -l`,
      `echo bus=$DBUS_SESSION_BUS_ADDRESS`,
      `ls /proc | grep -E '^[0-9]+$' | wc -l`,
    ].join("; echo; ");
    const command = bubblewrapCommand(plan, { file: "/bin/sh", args: ["-c", script] });
    // A denied path that does not exist is not mounted over, so nothing is created in the home folder.
    expect(command.args.join(" ")).not.toContain(join(home, ".gnupg"));
    const run = spawnSync(command.file, command.args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" } });
    expect(run.status).toBe(0);
    for (const secret of ["SSH-FIXTURE", "CORE-FIXTURE", "CODEX-FIXTURE", "WALLET-FIXTURE", "WALLET-SOCKET", "OTHER-TMP"]) expect(run.stdout).not.toContain(secret);
    for (const allowed of ["CLAUDE-OWN", "PROJECT-OK", "CONTROL-OK", "CONFIG-OK"]) expect(run.stdout).toContain(allowed);
    const lines = run.stdout.trim().split("\n").map(line => line.trim());
    expect(lines).toContain("bus=");
    // Only the sandbox's own few processes are visible (sh, ls, grep, wc).
    expect(Number(lines.at(-1))).toBeLessThan(8);
    expect(lines).toContain("0");
  });

  it("runs a Claude bypass chat with its project writable and a sibling folder read-only", async () => {
    const home = temp(join(import.meta.dirname, "..", "..", "..", "tmp"));
    const project = join(home, "project");
    const sibling = join(home, "sibling");
    mkdirSync(project);
    mkdirSync(sibling);
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [],
      spawnPiped: (file, args, options) => {
        // Run the write with the mounts the chat launcher chose. Only the CLI is a stand-in.
        const cli = args.indexOf("/usr/bin/claude");
        expect(args.slice(args.indexOf("--") + 1, cli + 1)).toEqual(walledProgram("/usr/bin/claude"));
        const command = 'printf inside > marker && printf outside > ../sibling/marker';
        const probe = spawnSync(file, [...args.slice(0, cli), "/bin/sh", "-c", command], { ...options, encoding: "utf8" });
        expect(probe.status).not.toBe(0);
        expect(readFileSync(join(project, "marker"), "utf8")).toBe("inside");
        expect(existsSync(join(sibling, "marker"))).toBe(false);
        return new FakeProcess();
      },
    });
    try {
      await launcher.spawnChat({ harness: "claude-code", cwd: project, permissionMode: "bypassPermissions" });
    } finally { launcher.dispose(); }
  });

  it("keeps Codex's writes in the project, its own folder and a private /tmp", () => {
    const root = temp(join(import.meta.dirname, "..", "..", "..", "tmp"));
    const home = join(root, "home"); const project = join(home, "project");
    for (const dir of [".codex", "project", "elsewhere"]) mkdirSync(join(home, dir), { recursive: true });
    const plan: ConfinementPlan = { harness: "codex", home, cwd: project, userDataPath: join(home, "ud"),
      controlSocketDir: temp(), walletSocketDir: temp(), configDir: temp(), uid: process.getuid!() };
    const script = ["echo p > ./made", `echo c > ${home}/.codex/made`, "echo t > /tmp/made", `echo e > ${home}/elsewhere/made 2>/dev/null || echo blocked`].join("; ");
    const command = bubblewrapCommand(plan, { file: "/bin/sh", args: ["-c", script] });
    const run = spawnSync(command.file, command.args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(run.stdout.trim()).toBe("blocked");
    expect(readFileSync(join(project, "made"), "utf8")).toBe("p\n");
    expect(readFileSync(join(home, ".codex", "made"), "utf8")).toBe("c\n");
    expect(existsSync(join(home, "elsewhere", "made"))).toBe(false);
  });

  it("runs a chat in a session of its own: kill 0 inside leaves Desktop's process group alone", async () => {
    const home = temp(join(import.meta.dirname, "..", "..", "..", "tmp"));
    const project = join(home, "project");
    mkdirSync(project);
    let report = "";
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [],
      spawnPiped: (file, args, options) => {
        // The chat's own bwrap arguments; only the CLI is a stand-in, which signals its whole process group.
        const cli = args.indexOf("/usr/bin/claude");
        const walled = [file, ...args.slice(0, cli), "/bin/sh", "-c", "kill -TERM 0"];
        // A session of its own stands in for Desktop: it starts the launch the way Desktop does (in its process group)
        // next to an outside sleep, then says whether the sleep survived. Never this test's own group: without the
        // fix, kill 0 would end the test run instead of failing this test.
        const desktop = 'sleep 60 >/dev/null 2>&1 & outside=$!; trap "" TERM; "$@"; sleep 0.3; ' +
          'case "$(ps -o stat= -p $outside | tr -d " ")" in ""|Z*) echo killed;; *) echo alive; kill $outside;; esac';
        report = spawnSync("/usr/bin/setsid", ["-w", "/bin/sh", "-c", desktop, "sh", ...walled],
          { ...options, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" }).stdout.trim();
        return new FakeProcess();
      },
    });
    try {
      await launcher.spawnChat({ harness: "claude-code", cwd: project });
    } finally { launcher.dispose(); }
    expect(report).toBe("alive");
  });
});

// A real sandbox-exec run of the profile Desktop writes, against a fake home folder. A shell stands in for the CLI:
// what a CLI does to stop its own commands (a timeout, Ctrl-C, a hung child) is a kill like these.
const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe.skipIf(!canSeatbelt)("sandbox-exec confinement (macOS)", () => {
  const started: ChildProcess[] = [];
  const leftBehind: number[] = [];
  afterEach(() => {
    for (const child of started.splice(0)) child.kill("SIGKILL");
    for (const pid of leftBehind.splice(0)) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
  });

  /** The wall a Claude Code chat gets: a script runs in it with /bin/sh, or a program is started in it. */
  function wall() {
    const root = realpathSync(temp());
    const home = join(root, "home"); const project = join(home, "project");
    mkdirSync(project, { recursive: true });
    const plan: ConfinementPlan = { harness: "claude-code", home, cwd: project, userDataPath: join(home, "ud"),
      controlSocketDir: root, walletSocketDir: join(root, "wallet"), configDir: root, uid: process.getuid!() };
    const profile = join(root, "agenc-outside-agent.sb");
    const command = (file: string, args: readonly string[]) => seatbeltCommand(plan, { file, args }, profile);
    writePrivate(profile, command("/bin/sh", []).files[0]!.content);
    const options = { cwd: project, env: { PATH: "/usr/bin:/bin", HOME: home } };
    return {
      project, command,
      run: (script: string) => {
        const walled = command("/bin/sh", ["-c", script]);
        return spawnSync(walled.file, [...walled.args], { ...options, encoding: "utf8" });
      },
      start: (file: string, args: readonly string[]) => {
        const walled = command(file, args);
        const child = spawn(walled.file, [...walled.args], { ...options, stdio: "ignore" });
        started.push(child);
        return child;
      },
    };
  }

  /** A program started here, outside the wall: Desktop, Core, the wallet or anything else the person runs. */
  function outside(): ChildProcess {
    const child = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
    started.push(child);
    return child;
  }

  /** The signal that ended a child of this test, or null while it still runs. */
  async function endedBy(child: ChildProcess): Promise<NodeJS.Signals | null> {
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([once(child, "exit"), new Promise(resolve => setTimeout(resolve, 500))]);
    }
    return child.signalCode;
  }

  /** Whether a process this test did not start is gone (launchd reaps it). */
  async function gone(pid: number): Promise<boolean> {
    for (let waited = 0; waited < 2000; waited += 50) {
      try { process.kill(pid, 0); } catch { return true; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  }

  it("lets the agent signal itself and stop what it started, its children's children too", async () => {
    const box = wall();
    const run = box.run([
      "kill -0 $$ && echo itself=ok",
      "sleep 60 >/dev/null 2>&1 & child=$!",
      "kill $child && wait $child; echo child=$?",
      // A background process left behind by a shell that already ended: now launchd's child, still the agent's own.
      "( sleep 60 >/dev/null 2>&1 & echo $! > left-behind.pid )",
      "kill $(cat left-behind.pid) && echo left-behind=ok",
    ].join("\n"));
    const pid = Number(readFileSync(join(box.project, "left-behind.pid"), "utf8"));
    leftBehind.push(pid);
    expect(run.stderr).not.toContain("not permitted");
    expect(run.stdout).toBe("itself=ok\nchild=143\nleft-behind=ok\n");
    expect(await gone(pid)).toBe(true);
    leftBehind.pop();
  });

  it("refuses a process started outside the wall, which keeps running", async () => {
    const program = outside();
    const run = wall().run(`kill ${program.pid}`);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("Operation not permitted");
    expect(await endedBy(program)).toBeNull();
    expect(program.exitCode).toBeNull();
  });

  it("answers kill -0 about Desktop's own process, and refuses it every real signal", () => {
    const box = wall();
    // This test's process started the wall, as Desktop's main process starts a chat's agent. Signal 0 delivers nothing,
    // and liveness checks need its answer (Claude Code reads a refusal as a dead IDE and deletes its lock file).
    const answered = box.run(`kill -0 ${process.pid} && echo answered`);
    expect(answered.stderr).toBe("");
    expect(answered.stdout).toBe("answered\n");
    // Real signals go to a stand-in for Desktop: a shell that starts the wall, as Desktop starts a chat, and says after it
    // whether it is still there. Never this test's own process: a regression would end or freeze the run, not fail it.
    const probe = "for s in TERM KILL HUP INT STOP; do kill -s $s $PPID 2>/dev/null && echo $s=sent || echo $s=refused; done";
    const walled = box.command("/bin/sh", ["-c", probe]);
    const run = spawnSync("/bin/sh", ["-c", '"$@"; echo desktop=alive', "sh", walled.file, ...walled.args],
      { cwd: box.project, encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" });
    expect(run.stdout).toBe("TERM=refused\nKILL=refused\nHUP=refused\nINT=refused\nSTOP=refused\ndesktop=alive\n");
  });

  it("starts a chat in a session of its own, away from Desktop's terminal, and its stop ends all it left running", async () => {
    const home = temp(); const project = join(home, "project"); mkdirSync(project);
    const standIn = [
      "if (exec 3</dev/tty) 2>/dev/null; then echo terminal=yes; else echo terminal=no; fi",
      "sleep 60 >/dev/null 2>&1 & echo pid=$!",
      // One that ignores the stop's SIGTERM, and one left behind by a shell that already ended.
      "( trap '' TERM; exec sleep 60 ) >/dev/null 2>&1 & echo pid=$!",
      "( sleep 60 >/dev/null 2>&1 & echo pid=$! )",
      "echo self=$$",
      "wait",
    ].join("\n");
    // The real start inside the real wall; only the CLI after the wall's own arguments (-f profile) is a stand-in.
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      spawnPiped: (file, args, options) => spawnPiped(file, [...args.slice(0, 2), "/bin/sh", "-c", standIn], options) });
    try {
      const chat = await launcher.spawnChat({ harness: "claude-code", cwd: project });
      const lines: string[] = [];
      chat.process.onLine(line => lines.push(line));
      for (let waited = 0; waited < 5000 && !lines.some(line => line.startsWith("self=")); waited += 50) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const self = Number(lines.find(line => line.startsWith("self="))?.slice(5));
      const pids = lines.filter(line => line.startsWith("pid=")).map(line => Number(line.slice(4)));
      leftBehind.push(self, ...pids);
      expect(pids).toHaveLength(3);
      // No controlling terminal: even when Desktop was started from one, nothing can be typed into it from here.
      expect(lines).toContain("terminal=no");
      // The leader of its own session and process group.
      const [stat, group] = spawnSync("/bin/ps", ["-o", "stat=,pgid=", "-p", String(self)], { encoding: "utf8" }).stdout.trim().split(/\s+/);
      expect(stat).toContain("s");
      expect(Number(group)).toBe(self);
      // Every engine's stop ends in kill("SIGTERM"): the CLI and everything it left in its group are gone after it.
      const exited = new Promise<void>(resolve => chat.process.onExit(() => resolve()));
      chat.process.kill("SIGTERM");
      await exited;
      for (const pid of [self, ...pids]) expect(await gone(pid)).toBe(true);
      leftBehind.splice(0);
    } finally {
      launcher.dispose();
    }
  });

  it("runs a check in a session of its own, and ends what it leaves behind or what runs out of time", async () => {
    const project = realpathSync(temp());
    const env = { PATH: "/usr/bin:/bin" };
    const done = await runPiped("/bin/sh", ["-c", "ps -o stat=,pgid= -p $$; echo self=$$; sleep 60 >/dev/null 2>&1 & echo pid=$!"],
      { cwd: project, env, timeoutMs: 5000, maxBuffer: 4096 });
    const [state, self, child] = done.stdout.trim().split("\n");
    leftBehind.push(Number(child!.slice(4)));
    expect(done).toMatchObject({ code: 0, timedOut: false, overflow: false });
    expect(state!.trim().split(/\s+/)).toEqual([expect.stringContaining("s"), self!.slice(5)]);
    expect(await gone(Number(child!.slice(4)))).toBe(true);
    leftBehind.splice(0);
    const started = Date.now();
    const slow = await runPiped("/bin/sh", ["-c", "sleep 60"], { cwd: project, env, timeoutMs: 300, maxBuffer: 4096 });
    expect(slow).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("refuses another chat's agent walled by the same profile, while Desktop can still stop it", async () => {
    // Every sandbox-exec run is a sandbox of its own: two chats never share one, even with the same profile.
    const box = wall();
    const other = box.start("/bin/sleep", ["60"]);
    await new Promise(resolve => setTimeout(resolve, 300));
    const run = box.run(`kill ${other.pid}`);
    expect(run.stderr).toContain("Operation not permitted");
    expect(await endedBy(other)).toBeNull();
    other.kill("SIGTERM");
    expect(await endedBy(other)).toBe("SIGTERM");
  });
});

describe("DeepSeek Harness in Desktop", () => {
  it.skipIf(process.platform === "win32")("uses the paid reader's shell home and private fallback only in dsh chat", async () => {
    const home = temp(), cwd = join(home, "project"), moved = join(home, "my-dsh"), file = join(home, "sh");
    mkdirSync(cwd);
    const fallback = "dsh-shell-fixture-123456";
    writeFileSync(file, `#!/bin/sh\nexport DSH_HOME="${moved}" DEEPSEEK_API_KEY=${fallback} GROK_HOME=/other\nexec /bin/sh -c "$4"\n`, { mode: 0o700 });
    const base: NodeJS.ProcessEnv = { HOME: home, PATH: "/bin" };
    const shell = createSellerEnv({ shell: file, own: () => base });
    const reader = ownKeyReaders(shell).dsh!;
    expect(await reader.readAsync()).toBe(fallback);
    const runs: Record<string, string>[] = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], shell, platform: "linux",
      spawnPiped: (_file, args, { env }) => {
        expect(args.join(" ")).not.toContain(fallback);
        runs.push(env);
        return new FakeProcess();
      } });
    const chat = await launcher.spawnChat({ harness: "dsh", cwd });
    expect(runs[0]).toEqual({ HOME: home, PATH: "/usr/bin:/bin", DSH_HOME: moved, DEEPSEEK_API_KEY: reader.read() });
    expect(JSON.stringify([shell.snapshot(), chat.mcpServers])).not.toContain(fallback);
    expect(() => launcher.checkWorktreePath("opencode", moved)).toThrow(/private/);
    await launcher.spawnChat({ harness: "opencode", cwd });
    expect(runs[1]).not.toHaveProperty("DSH_HOME");
    expect(runs[1]).not.toHaveProperty("DEEPSEEK_API_KEY");
    base.DEEPSEEK_BASE_URL = "https://other.test";
    expect(reader.read()).toBeNull();
    await launcher.spawnChat({ harness: "dsh", cwd });
    expect(runs[2]).not.toHaveProperty("DEEPSEEK_API_KEY");
    expect(runs[2]).not.toHaveProperty("DEEPSEEK_BASE_URL");
  });

  it("inherits only its documented settings and DeepSeek credential, never its parent session's overrides", () => {
    const env = { PATH: "/bin", DSH_HOME: "/h/dsh", DSH_TELEMETRY_DISABLED: "1", DEEPSEEK_API_KEY: "test-only" };
    expect(outsideAgentEnv({ ...env, DSH_PERMISSION_MODE: "danger-full-access", DSH_OTHER: "other", PRIVATE_PLUGIN_TOKEN: "other",
      OPENAI_API_KEY: "other", DEEPSEEK_BASE_URL: "other" }, "dsh")).toEqual(env);
    expect(outsideAgentEnv(env, "grok")).toEqual({ PATH: "/bin" });
    expect(builtinLogin("dsh")).toBeUndefined();
  });

  it.each([undefined, "~/my-dsh"])("uses the person's dsh folder (%s) and supplies Market only to the chat", async setting => {
    const home = temp();
    const cwd = join(home, "project"); mkdirSync(cwd);
    const own = join(home, setting ? "my-dsh" : ".dsh");
    const places: [string, string][] = [];
    const revoked: string[] = [];
    const process = new FakeProcess();
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked, places, platform: "linux",
      baseEnv: { HOME: home, ...(setting ? { DSH_HOME: setting } : { DEEPSEEK_API_KEY: "test-only" }) },
      spawnPiped: (_file, args, { env }) => {
        expect(env.DSH_HOME).toBe(own);
        expect(env).not.toHaveProperty("AGENC_MARKET_BRIDGE_TOKEN");
        expect(env).not.toHaveProperty("AGENC_MARKET_BRIDGE_SOCKET");
        expect(Object.hasOwn(env, "DEEPSEEK_API_KEY")).toBe(!setting);
        expect(args.join(" ")).toContain(`--bind ${own} ${own}`);
        expect(args.slice(-4, -1)).toEqual(["/usr/bin/dsh", "acp", "--patch"]);
        const patch = readFileSync(args.at(-1)!, "utf8");
        expect(JSON.parse(patch)[0].config.defaultPreset).toBe("workspace-write");
        expect(args.join(" ") + patch).not.toContain("test-only");
        return process;
      } });
    await expect(launcher.launch({ harness: "dsh", windowId: 1, cwd })).rejects.toThrow("Agent menu");
    const started = await launcher.spawnChat({ harness: "dsh", cwd, permissionMode: "acceptEdits" });
    expect(places).toEqual([["dsh", "chat"]]);
    expect(started.mcpServers).toMatchObject([{ name: "agenc_market", command: BRIDGE.command, args: BRIDGE.args }]);
    expect(JSON.stringify(started.mcpServers)).not.toContain("test-only");
    expect(existsSync(own)).toBe(true);
    expect(() => launcher.checkWorktreePath("codex", own)).toThrow(/private/);
    process.exit(0);
    expect(revoked).toEqual(["dsh"]);
    expect(existsSync(own)).toBe(true);
  });

  it("refuses a DSH_HOME covering the person's home or Desktop data", async () => {
    const home = temp();
    for (const DSH_HOME of [home, join(home, "ud", "subfolder")]) {
      const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], baseEnv: { DSH_HOME } });
      await expect(launcher.spawnChat({ harness: "dsh", cwd: home })).rejects.toThrow("DSH_HOME");
    }
  });
});

describe("the chat's permission choice for OpenCode and Pi (agentPermissions.ts)", () => {
  const launch = async (harness: "opencode" | "pi", permissionMode?: "default" | "acceptEdits" | "bypassPermissions", baseEnv?: Record<string, string>) => {
    const home = temp(); const cwd = join(home, "project"); mkdirSync(cwd);
    const runs: Array<{ args: readonly string[]; env: Record<string, string> }> = [];
    const launcher = fakeLauncher({ home, userData: join(home, "ud"), started: [], revoked: [], platform: "darwin",
      ...(baseEnv ? { baseEnv: { ...baseEnv, HOME: home } } : {}),
      spawnPiped: (_file, args, options) => { runs.push({ args: [...args], env: options.env }); return new FakeProcess(); } });
    await launcher.spawnChat({ harness, cwd, ...(permissionMode ? { permissionMode } : {}) });
    return runs[0]!;
  };

  it("OpenCode gets its own settings for the choice in OPENCODE_PERMISSION, over the person's own", async () => {
    const own = { PATH: "/usr/bin:/bin", OPENCODE_PERMISSION: JSON.stringify({ bash: "allow", edit: "allow" }) };
    for (const [mode, expected] of [
      ["default", { edit: "ask", bash: "ask", webfetch: "ask" }],
      ["acceptEdits", { edit: "allow", bash: "ask", webfetch: "ask" }],
      ["bypassPermissions", { edit: "allow", bash: "allow", webfetch: "allow" }],
    ] as const) {
      const run = await launch("opencode", mode, own);
      expect(JSON.parse(run.env.OPENCODE_PERMISSION!)).toEqual(expected);
      // Its ACP mode starts as before: the choice is a setting, not an option.
      expect(run.args.slice(2)).toEqual(["/usr/bin/opencode", "acp"]);
    }
    // No choice (the chat look off): nothing of Desktop's, as before.
    expect((await launch("opencode", undefined, own)).env.OPENCODE_PERMISSION).toBe(outsideAgentEnv(own, "opencode").OPENCODE_PERMISSION);
  });

  it("OpenCode 2.x gets the same settings in OPENCODE_CONFIG_CONTENT, over the person's own content, the rest of it kept", async () => {
    // OpenCode 2.3.2 dropped OPENCODE_PERMISSION and allows every tool by default: it reads the run's settings only
    // from OPENCODE_CONFIG_CONTENT, merged after the global and the project config (measured on the binary).
    const mine = `{
      // the person's own
      "model": "stub/m",
      "permission": { "edit": "allow", "*": "allow", "read": "ask" },
    }`;
    const own = { PATH: "/usr/bin:/bin", OPENCODE_CONFIG_CONTENT: mine };
    for (const [mode, expected] of [
      ["default", { edit: "ask", bash: "ask", webfetch: "ask" }],
      ["acceptEdits", { edit: "allow", bash: "ask", webfetch: "ask" }],
      ["bypassPermissions", { edit: "allow", bash: "allow", webfetch: "allow" }],
    ] as const) {
      const run = await launch("opencode", mode, own);
      const content = JSON.parse(run.env.OPENCODE_CONFIG_CONTENT!) as { model: string; permission: Record<string, string> };
      expect(content.model).toBe("stub/m");
      // OpenCode 2.x takes the last matching rule, so Desktop's keys come after the person's "*".
      expect(Object.entries(content.permission)).toEqual([["*", "allow"], ["read", "ask"], ...Object.entries(expected)]);
      expect(JSON.parse(run.env.OPENCODE_PERMISSION!)).toEqual(expected);
      // Without content of the person's own, only Desktop's settings.
      expect(JSON.parse((await launch("opencode", mode)).env.OPENCODE_CONFIG_CONTENT!)).toEqual({ permission: expected });
    }
    // No choice: the person's own content as it was.
    expect((await launch("opencode", undefined, own)).env.OPENCODE_CONFIG_CONTENT).toBe(mine);
  });

  it("Pi loads Desktop's extension from the run's private folder on Ask and Edits, and runs as before on Full access", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const run = await launch("pi", mode);
      // Desktop's instructions come first (piMarket.ts), then the RPC mode and the extension.
      const all = run.args.slice(2);
      expect(all.slice(1, 3)).toEqual(["--append-system-prompt", "Market instructions. " + PI_MARKET_INSTRUCTIONS]);
      const program = [all[0]!, ...all.slice(3)];
      expect(program.slice(0, 5)).toEqual(["/usr/bin/pi", "--mode", "rpc", "--no-approve", "-e"]);
      expect(program).toHaveLength(6);
      const file = program[5]!;
      expect(file.endsWith("/agenc-permissions.ts")).toBe(true);
      const source = readFileSync(file, "utf8");
      expect(source).toContain("agenc-desktop:permission");
      expect(source.includes('"write"')).toBe(mode === "acceptEdits");
      expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    }
    const plain = ["/usr/bin/pi", "--append-system-prompt", "Market instructions. " + PI_MARKET_INSTRUCTIONS, "--mode", "rpc", "--no-approve"];
    expect((await launch("pi", "bypassPermissions")).args.slice(2)).toEqual(plain);
    expect((await launch("pi")).args.slice(2)).toEqual([...plain, "-e", expect.stringMatching(/agenc-permissions\.ts$/)]);
  });
});

// Inspect the commands actually handed to spawn, including the second
// process of Hermes. Check the last covering mount, including bind-backs.
function covered(args: readonly string[], path: string): boolean {
  let hidden = false;
  for (let i=0; i<args.length && args[i]!=="--"; i++) {
    const cover = args[i]==="--tmpfs";
    if (!cover && !["--bind","--ro-bind","--bind-try","--ro-bind-try"].includes(args[i]!)) continue;
    const source = cover ? undefined : args[++i];
    const dest = args[++i]!;
    if (path === dest || path.startsWith(dest === "/" ? "/" : dest + "/")) hidden = cover || source === "/dev/null";
  }
  return hidden;
}

const walls = Object.values(HARNESSES).flatMap(({id}) => (["darwin","linux"] as const).map(platform=>({id,platform})));
it.each(walls)("Messages wall $id $platform alone never permits reading and covers the service paths", async ({id,platform})=>{
  const {marketSocketPath,settingsPath,marketDataDir,backupSource} = await import("../market/marketHost.js");
  const {walletPath,secretPath} = await import("../market/marketSecrets.js");
  const {connectionFile} = await import("../market/marketConnection.js");
  const {botPaths} = await import("../headless/bot/paths.js");
  const home = temp(join(import.meta.dirname,"..","..","..","tmp"));
  const appData = join(home,"appData"), userData = join(appData,"AgenC");
  const cwd = join(home,"project");
  const moved = join(home,"moved");
  const uid = process.getuid!();
  const extraDenied = [...desktopFolders(appData),moved];
  const bot = botPaths(join(home,".agenc-market"));
  const elsewhere = botPaths(moved);
  const sockets = [marketSocketPath(userData,"mainnet"),marketSocketPath(userData,"sandbox"),
    bot.walletSocket,elsewhere.walletSocket,botPaths(join(home,"x".repeat(105))).walletSocket];
  const places = [userData,...extraDenied,join(home,".agenc"),join(home,".local/share/keyrings"),
    join(home,".config/solana"),join(home,".local/share/agenc-wallet"),bot.home];
  for (const dir of [cwd,...places]) mkdirSync(dir,{recursive:true});
  const files = [...places,marketDataDir(userData),walletPath(userData),secretPath(userData),settingsPath(userData),
    connectionFile(userData),backupSource(userData),bot.config,bot.wallet,bot.machineKey,bot.ownerKey,
    bot.connection,bot.backups,elsewhere.wallet,elsewhere.backups,...sockets];
  const hermes = fakePrivateHermes(join(userData+"-hermes","oa-chat-1"));
  hermes.wall = at => ({home:at,runtime:join(desktopHermesRuntimeRoot(uid,platform),"oa-chat-1"),
    installRead:["hermes-agent","tools","installs"].map(name=>join(home,".hermes",name)),installLocks:[]});
  hermes.ready = true;
  const launch = async (unconfinedForTests:boolean) => {
    let proof: (()=>boolean) | undefined;
    const runs: FakeProcess[] = [];
    const launcher = fakeLauncher({home,userData,platform,privateHermes:hermes,started:[],revoked:[],unconfinedForTests,
      wall:{walletSocketDir:dirname(sockets[0]!),extraDenied,uid}, proof: check=>{ proof=check; },
      baseEnv:{HOME:home,PATH:"/usr/bin:/bin",AGENC_WALLET_SOCKET:sockets[0]!,AGENC_OWNER_TOKEN:"dummy",
        DBUS_SESSION_BUS_ADDRESS:"dummy",SSH_AUTH_SOCK:"dummy"},
      spawnPiped: (file,args,{env}) => {
        expect(proof?.()).toBe(false);
        for (const name of ["AGENC_WALLET_SOCKET","AGENC_OWNER_TOKEN","DBUS_SESSION_BUS_ADDRESS","SSH_AUTH_SOCK"])
          expect(env[name]).toBeUndefined();
        if (!unconfinedForTests && platform==="linux") {
          expect(file).toContain("bwrap");
          for (const path of [...files,"/run/user/"+uid+"/bus"]) expect(covered(args,canonicalPath(path)),path).toBe(true);
        } else if (!unconfinedForTests) {
          expect(file).toBe("/usr/bin/sandbox-exec");
          const profile = readFileSync(args[args.indexOf("-f")+1]!,"utf8");
          const denies = (path: string, access: "read" | "write" | "socket" = "read") => {
            const operation = {
              read: /^\((allow|deny) file-read\* /,
              write: /^\((allow|deny) (file-read\* )?file-write\* /,
              socket: /^\((allow|deny) network-outbound \(remote unix-socket /,
            }[access];
            let denied = false;
            for (const line of profile.split("\n")) {
              if (!operation.test(line)) continue;
              // Grouped denies use require-all on the parent. Count only
              // the named children. A later allow can give a folder back.
              const group = line.indexOf("(require-any");
              const paths = group < 0 ? line : line.slice(group);
              if ([...paths.matchAll(/\(subpath "([^"]+)"\)/g)].some(([,place])=>path===place || path.startsWith(place+"/")))
                denied = line.startsWith("(deny ");
            }
            return denied;
          };
          for (const path of files) {
            expect(denies(canonicalPath(path)), path).toBe(true);
            expect(denies(canonicalPath(path), "write"), path).toBe(true);
          }
          for (const path of sockets) expect(denies(canonicalPath(path), "socket"), path).toBe(true);
          for (const path of [join(home,"Library/Keychains"),"/Library/Keychains"])
            expect(denies(canonicalPath(path)),path).toBe(!HARNESSES[id].keychain);
          expect(profile.includes('(deny mach-lookup (global-name "com.apple.SecurityServer"))')).toBe(!HARNESSES[id].keychain);
        }
        const process = new FakeProcess();
        runs.push(process);
        return process;
      }});
    const result = await launcher.spawnChat({harness:id,cwd,chat:"oa-chat-1"});
    expect(runs).toHaveLength(id==="hermes"?2:1);
    expect(result.confinement).toBe(unconfinedForTests?"none":platform==="linux"?"bubblewrap":"sandbox-exec");
    return {proof,exit:()=>{runs[0]!.exit(0);expect(proof?.()).toBe(false);launcher.dispose();}};
  };
  const yes = await launch(false);
  const no = await launch(true);
  expect(yes.proof?.()).toBe(false);
  expect(no.proof?.()).toBe(false);
  yes.exit();
  expect(yes.proof?.()).toBe(false);
  no.exit();
});

it("keeps a wallet's key from the login shell away from a chat that talks with others", async () => {
  const key = "[" + Array.from({length:64},(_,i)=>i+1).join(",") + "]";
  const home = temp(join(import.meta.dirname,"..","..","..","tmp")), cwd = join(home,"project"), userData = join(home,"ud");
  for (const dir of [cwd,userData]) mkdirSync(dir,{recursive:true});
  const start = async (chat: string, extra: Record<string,string>) => {
    let proof: (()=>boolean) | undefined, seen: Record<string,string|undefined> = {};
    const launcher = fakeLauncher({home,userData,platform:"linux",started:[],revoked:[],unconfinedForTests:false,
      wall:{walletSocketDir:join(home,"s"),extraDenied:[],uid:process.getuid!()}, proof: check=>{ proof=check; },
      baseEnv:{HOME:home,PATH:"/usr/bin:/bin",NPM_TOKEN:"kept",...extra},
      spawnPiped: (_file,_args,{env}) => { seen = env; return new FakeProcess(); }});
    await launcher.spawnChat({harness:"claude-code",cwd,chat});
    const may = proof?.();
    launcher.dispose();
    return {may,seen};
  };
  // An ordinary chat keeps the person's own environment. It can only send once.
  const ordinary = await start("oa-keys-1",{SOLANA_PRIVATE_KEY:"dummy",DEPLOY:key});
  expect(ordinary.seen).toMatchObject({NPM_TOKEN:"kept",SOLANA_PRIVATE_KEY:"dummy",DEPLOY:key});
  expect(ordinary.may).toBe(false);
  expect(chatWallet.mark("oa-keys-2","messages")).toBeUndefined();
  const talking = await start("oa-keys-2",{SOLANA_PRIVATE_KEY:"dummy",DEPLOY:key});
  expect(talking.seen.NPM_TOKEN).toBe("kept");
  expect(talking.seen.SOLANA_PRIVATE_KEY).toBeUndefined();
  expect(talking.seen.DEPLOY).toBeUndefined();
  expect(talking.may).toBe(false); // No start report yet.
  // Paths and ordinary sign-ins count for nothing here.
  expect((await start("oa-keys-3",{SOLANA_KEYPAIR:cwd,ANCHOR_WALLET:"~/.config/solana/dev.json",PORTS:"[3000,3001]"})).may).toBe(false);
});

it.skipIf(!(canBwrap || process.platform==="darwin" && existsSync("/usr/bin/sandbox-exec")))(
  "Messages wall live file and socket check with invented contents", async () => {
    const {createServer} = await import("node:net");
    const {marketSocketPath,settingsPath} = await import("../market/marketHost.js");
    const home = temp(join(import.meta.dirname,"..","..","..","tmp"));
    const cwd=join(home,"project"), userDataPath=join(home,"profile"), configDir=temp();
    const settings = settingsPath(userDataPath), socket=marketSocketPath(userDataPath,"mainnet");
    for (const path of [cwd,dirname(settings),dirname(socket)]) mkdirSync(path,{recursive:true,mode:0o700});
    writeFileSync(settings,"fixture");
    const fixture = createServer(client=>client.end());
    fixture.listen(socket);
    await once(fixture,"listening");
    try {
      const probe = 'import socket,sys,os\nassert os.path.exists(sys.argv[1])\ntry: open(sys.argv[2]); sys.exit(1)\nexcept OSError: pass\ns=socket.socket(socket.AF_UNIX)\nassert s.connect_ex(sys.argv[3]) != 0';
      for (const {id,platform} of walls.filter(w=>w.platform===process.platform)) {
        const plan = {harness:id,home,cwd,userDataPath,configDir,walletSocketDir:dirname(socket),uid:process.getuid!()};
        const program = {file:"/usr/bin/python3",args:["-I","-c",probe,cwd,settings,socket]};
        const command = platform==="linux" ? bubblewrapCommand(plan,program)
          : seatbeltCommand(plan,program,join(configDir,"agenc-outside-agent.sb"));
        for (const file of command.files) writeFileSync(join(configDir,file.name),file.content);
        const run = spawnSync(command.file,command.args,{env:{HOME:home,PATH:"/usr/bin:/bin"},encoding:"utf8",timeout:5000});
        expect(run.status,id+" "+run.stderr).toBe(0);
      }
    } finally { fixture.close(); }
  });

describe.each(["claude-code", "codex", "antigravity"] as const)("Mac Messages profile for %s", harness => {
  it.each(["sealed", "Keychain", "unreadable", "damaged", "pending", "changed after Allow"])("%s", async state => {
    const journal = await import("../chatWallet.js");
    const { secretPath } = await import("../market/marketSecrets.js");
    const home = temp(), userData = join(home, "profile"), cwd = join(home, "project");
    const path = secretPath(userData);
    mkdirSync(cwd);
    mkdirSync(dirname(path), { recursive: true });
    journal.openChatWallet(userData);
    const sealed = JSON.stringify({ sealed: Buffer.alloc(64, 7).toString("base64") });
    const direct = JSON.stringify({ sealed: "macos-keychain:v1" });
    writeFileSync(path, sealed);
    let proof: (() => boolean) | undefined;
    const spawnPiped = vi.fn(() => new FakeProcess());
    const launcher = fakeLauncher({ home, userData, platform:"darwin", started:[], revoked:[], spawnPiped,
      proof: check => { proof = check; } });
    const start = () => launcher.spawnChat({ chat:"mac", harness, cwd });
    try {
      const first = await start();
      expect(proof?.()).toBe(false);
      expect(messagesWall(harness, "darwin", userData)).toBe(true);
      // The marker can change while the native sheet is open.
      if (state === "changed after Allow") expect(journal.chatWallet.mark("mac", "messages")).toBeUndefined();
      if (state === "unreadable") { rmSync(path); mkdirSync(path); }
      else if (state === "damaged") writeFileSync(path, "{");
      else if (state === "pending") writeFileSync(path + ".new", direct);
      else if (state !== "sealed") writeFileSync(path, direct);
      expect(messagesWall(harness, "darwin", userData)).toBe(state === "sealed");
      expect(proof?.()).toBe(false);
      (first.process as FakeProcess).exit(0);
      if (state === "changed after Allow") {
        await expect(start()).rejects.toThrow(/only send once|one message at a time/);
        expect(spawnPiped).toHaveBeenCalledOnce();
        expect(journal.chatWallet.state("mac")).toBe("messages");
      } else {
        await start();
        expect(proof?.()).toBe(false);
      }
    } finally { launcher.dispose(); }
  });
});
