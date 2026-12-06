import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({}),
  listProviderKeys: () => ["CUSTOM_PROVIDER_PASSWORD"],
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp/agenc-desktop-grok-oauth-test",
    getVersion: () => "test",
  },
  shell: { openExternal: vi.fn(async () => {}) },
}));

import { DaemonBridge } from "../src/main/daemon.js";
import { helpListsCommand } from "../src/main/daemon/cli.js";

type ChildProcessMock = EventEmitter & {
  readonly stdin: PassThrough;
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly kill: ReturnType<typeof vi.fn>;
};

function childProcessMock(): ChildProcessMock {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
}

function finishChild(
  child: ChildProcessMock,
  output: string,
  code = 0,
): void {
  child.stdout.emit("data", Buffer.from(output));
  child.emit("exit", code);
  child.emit("close", code);
}

// Match the built Core's real top-level usage shape. grok-login also has a
// command-summary row, while grok-logout is advertised only in Usage.
const GROK_HELP =
  "Usage:\n       agenc grok-login [device] [--json]\n" +
  "       agenc grok-logout [--json]\n" +
  "Commands:\n  grok-login  Sign in to X / xAI\n";

async function startSupportedLogin(
  bridge: DaemonBridge,
  onProgress?: Parameters<DaemonBridge["grokOauthLogin"]>[0],
): Promise<{
  readonly login: Promise<string>;
  readonly help: ChildProcessMock;
  readonly auth: ChildProcessMock;
}> {
  const help = childProcessMock();
  const auth = childProcessMock();
  const initialSpawnCount = spawnMock.mock.calls.length;
  spawnMock.mockReturnValueOnce(help).mockReturnValueOnce(auth);
  const login = bridge.grokOauthLogin(onProgress);
  finishChild(help, GROK_HELP);
  await vi.waitFor(() =>
    expect(spawnMock).toHaveBeenCalledTimes(initialSpawnCount + 2),
  );
  return { login, help, auth };
}

describe("Grok OAuth bridge", () => {
  beforeEach(() => {
    // An existing executable makes command resolution deterministic while the
    // child itself remains mocked and never runs.
    vi.stubEnv("AGENC_BIN", "/bin/sh");
    vi.stubEnv("AGENC_HOME", "/tmp/agenc-desktop-grok-oauth-test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("preflights capability then launches Core directly instead of macOS script", async () => {
    const bridge = new DaemonBridge();
    const { login, auth } = await startSupportedLogin(bridge);

    expect(spawnMock.mock.calls[0]?.slice(0, 2)).toEqual([
      "/bin/sh",
      ["--help"],
    ]);
    expect(spawnMock.mock.calls[1]).toEqual([
      "/bin/sh",
      ["grok-login", "--json"],
      expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] }),
    ]);
    expect(spawnMock.mock.calls[1]?.[0]).not.toMatch(/(?:^|\/)script$/);

    finishChild(
      auth,
      '{"ok":true,"signedIn":true,"account":"xAI account"}\n',
    );
    await expect(login).resolves.toBe("xAI account");
  });

  it("waits for stdio close before parsing capability and login output", async () => {
    const help = childProcessMock();
    const auth = childProcessMock();
    spawnMock.mockReturnValueOnce(help).mockReturnValueOnce(auth);
    const bridge = new DaemonBridge();

    const login = bridge.grokOauthLogin();
    help.emit("exit", 0);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    help.stdout.emit("data", Buffer.from(GROK_HELP));
    help.emit("close", 0);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));

    auth.emit("exit", 0);
    auth.stdout.emit(
      "data",
      Buffer.from('{"ok":true,"signedIn":true,"account":"drained"}\n'),
    );
    auth.emit("close", 0);
    await expect(login).resolves.toBe("drained");
  });

  it("does not launch an unknown command on an older Core and can retry after update", async () => {
    const oldHelp = childProcessMock();
    spawnMock.mockReturnValueOnce(oldHelp);
    const bridge = new DaemonBridge();

    const unsupported = bridge.grokOauthLogin();
    finishChild(oldHelp, "Commands:\n  providers\n");
    await expect(unsupported).rejects.toThrow(/update AgenC Core/i);
    expect(spawnMock).toHaveBeenCalledTimes(1);

    const { login, auth } = await startSupportedLogin(bridge);
    finishChild(auth, '{"ok":true,"signedIn":true}\n');
    await expect(login).resolves.toBe("");
  });

  it("retries capability detection after a transient probe failure", async () => {
    const failedHelp = childProcessMock();
    spawnMock.mockReturnValueOnce(failedHelp);
    const bridge = new DaemonBridge();

    const first = bridge.grokOauthLogin();
    failedHelp.stderr.emit("data", Buffer.from("Core is still starting"));
    failedHelp.emit("exit", 1);
    failedHelp.emit("close", 1);
    await expect(first).rejects.toThrow("Core is still starting");

    const { login, auth } = await startSupportedLogin(bridge);
    finishChild(auth, '{"ok":true,"signedIn":true}\n');
    await expect(login).resolves.toBe("");
  });

  it("scrubs stored and shell provider secrets from capability and auth commands", async () => {
    vi.stubEnv("XAI_API_KEY", "xai-secret");
    vi.stubEnv("MODEL_API_KEY", "meta-secret");
    vi.stubEnv("RANDOM_SERVICE_TOKEN", "token-secret");
    vi.stubEnv("CUSTOM_PROVIDER_PASSWORD", "stored-secret");
    vi.stubEnv("AGENC_CONFIG_DIR", "/tmp/agenc-config");
    const bridge = new DaemonBridge();
    const { login, auth } = await startSupportedLogin(bridge);

    for (const call of spawnMock.mock.calls.slice(0, 2)) {
      const env = (call[2] as { env: NodeJS.ProcessEnv }).env;
      expect(env.XAI_API_KEY).toBeUndefined();
      expect(env.MODEL_API_KEY).toBeUndefined();
      expect(env.RANDOM_SERVICE_TOKEN).toBeUndefined();
      expect(env.CUSTOM_PROVIDER_PASSWORD).toBeUndefined();
      expect(env.AGENC_HOME).toBe(
        "/tmp/agenc-desktop-grok-oauth-test",
      );
      expect(env.AGENC_CONFIG_DIR).toBe("/tmp/agenc-config");
    }

    finishChild(auth, '{"ok":true,"signedIn":true}\n');
    await login;
  });

  it("streams chunked browser and device progress with only allowlisted fields", async () => {
    const progress = vi.fn();
    const bridge = new DaemonBridge();
    const { login, auth } = await startSupportedLogin(bridge, progress);

    auth.stdout.emit(
      "data",
      Buffer.from(
        '{"stage":"authorize","flow":"browser","url":"https://x.ai/auth","accessToken":"never-forward',
      ),
    );
    auth.stdout.emit(
      "data",
      Buffer.from(
        '"}\n{"stage":"device_fallback","flow":"device"}\n' +
          '{"stage":"device_authorize","flow":"device","url":"https://x.ai/device","userCode":"ABCD-EFGH","refreshToken":"never-forward"}\n',
      ),
    );
    finishChild(auth, '{"ok":true,"signedIn":true,"account":"acid"}\n');

    await expect(login).resolves.toBe("acid");
    expect(progress.mock.calls.map(([entry]) => entry)).toEqual([
      {
        stage: "authorize",
        flow: "browser",
        url: "https://x.ai/auth",
      },
      { stage: "device_fallback", flow: "device" },
      {
        stage: "device_authorize",
        flow: "device",
        url: "https://x.ai/device",
        userCode: "ABCD-EFGH",
      },
    ]);
  });

  it("surfaces Core's structured login rejection without a TUI timeout", async () => {
    const bridge = new DaemonBridge();
    const { login, auth } = await startSupportedLogin(bridge);
    finishChild(
      auth,
      '{"stage":"callback_received","flow":"browser"}\n' +
        '{"ok":false,"error":"xAI rejected the OAuth callback: state mismatch","code":"callback_state"}\n',
      1,
    );

    await expect(login).rejects.toThrow(
      "xAI rejected the OAuth callback: state mismatch",
    );
  });

  it("uses the cached capability and structured Core command for logout", async () => {
    const bridge = new DaemonBridge();
    const { login, auth: loginChild } = await startSupportedLogin(bridge);
    finishChild(loginChild, '{"ok":true,"signedIn":true}\n');
    await login;

    const logoutChild = childProcessMock();
    spawnMock.mockReturnValueOnce(logoutChild);
    const logout = bridge.grokOauthLogout();
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(3));

    expect(spawnMock.mock.calls[2]?.slice(0, 2)).toEqual([
      "/bin/sh",
      ["grok-logout", "--json"],
    ]);
    finishChild(logoutChild, '{"ok":true,"signedIn":false}\n');
    await expect(logout).resolves.toBeUndefined();
  });

  it.each([
    [
      "shares a row with grok-login",
      // Core main's real help rows (runtime/src/bin/agenc-main.ts).
      "Usage: agenc [options]\n" +
        "       agenc <grok-login|grok-logout|grok-auth-status> [--json]\n" +
        "Commands:\n" +
        "  grok-login | grok-logout                  Manage X / xAI subscription sign-in\n" +
        "  grok-auth-status                          Inspect X / xAI sign-in\n",
    ],
    ["has its own usage row", GROK_HELP],
  ])("signs out when Core's help lists grok-logout as it %s", async (_shape, help) => {
    const bridge = new DaemonBridge();
    const helpChild = childProcessMock();
    const logoutChild = childProcessMock();
    spawnMock.mockReturnValueOnce(helpChild).mockReturnValueOnce(logoutChild);
    const logout = bridge.grokOauthLogout();
    finishChild(helpChild, help);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));

    expect(spawnMock.mock.calls[1]?.slice(0, 2)).toEqual([
      "/bin/sh",
      ["grok-logout", "--json"],
    ]);
    finishChild(logoutChild, '{"ok":true,"signedIn":false}\n');
    await expect(logout).resolves.toBeUndefined();
  });

  it("refuses to sign out on a Core whose help has no grok-logout", async () => {
    const bridge = new DaemonBridge();
    const helpChild = childProcessMock();
    spawnMock.mockReturnValueOnce(helpChild);
    const logout = bridge.grokOauthLogout();
    finishChild(
      helpChild,
      "Commands:\n" +
        "  login | logout | whoami                  Manage the configured auth session\n" +
        "  openai-login | openai-logout              Manage OpenAI ChatGPT sign-in\n" +
        "  grok-login                                Sign in to X / xAI\n",
    );

    await expect(logout).rejects.toThrow(
      "This AgenC Core does not support Grok OAuth from Desktop yet.",
    );
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a description", "Commands:\n  grok-auth-status   Inspect X sign-in; use grok-logout to sign out\n"],
    ["a help topic", "Usage: agenc help grok-logout\nCommands:\n  grok-login   Sign in to X / xAI\n"],
    ["a note under Commands", "Commands:\n  grok-login   Sign in to X / xAI\n  grok-logout is unavailable in this build\n"],
    ["a row outside Commands", "Options:\n  grok-logout   Not a command here\n"],
  ])("does not treat a mention of grok-logout in %s as the command", async (_where, help) => {
    const bridge = new DaemonBridge();
    const helpChild = childProcessMock();
    spawnMock.mockReturnValueOnce(helpChild);
    const logout = bridge.grokOauthLogout();
    finishChild(helpChild, help);

    await expect(logout).rejects.toThrow(
      "This AgenC Core does not support Grok OAuth from Desktop yet.",
    );
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("checks Core's commands again after a sign-out fails", async () => {
    const bridge = new DaemonBridge();
    const firstHelp = childProcessMock();
    const failedLogout = childProcessMock();
    spawnMock.mockReturnValueOnce(firstHelp).mockReturnValueOnce(failedLogout);
    const first = bridge.grokOauthLogout();
    finishChild(firstHelp, GROK_HELP);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));
    finishChild(failedLogout, '{"ok":false,"error":"Unknown command"}\n', 1);
    await expect(first).rejects.toThrow();

    const secondHelp = childProcessMock();
    const logout = childProcessMock();
    spawnMock.mockReturnValueOnce(secondHelp).mockReturnValueOnce(logout);
    const second = bridge.grokOauthLogout();
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(3));
    expect(spawnMock.mock.calls[2]?.slice(0, 2)).toEqual(["/bin/sh", ["--help"]]);
    finishChild(secondHelp, GROK_HELP);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(4));
    finishChild(logout, '{"ok":true,"signedIn":false}\n');
    await expect(second).resolves.toBeUndefined();
  });

  it("reads long help output in linear time", () => {
    const help = `${"\n".repeat(200_000)}Commands:\n  ${"a|".repeat(50_000)}a x\n  grok-login | grok-logout   Manage X / xAI sign-in\n`;
    const started = performance.now();
    expect(helpListsCommand(help, "grok-logout")).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each(["error", "close"] as const)(
    "forgets auth children on %s before app shutdown",
    async (event) => {
      const bridge = new DaemonBridge();
      const { login, auth } = await startSupportedLogin(bridge);

      if (event === "error") {
        auth.emit("error", new Error("spawn failed"));
        await expect(login).rejects.toThrow("spawn failed");
      } else {
        auth.emit("close", 1);
        await expect(login).rejects.toThrow(
          "The sign-in ended without reporting a result",
        );
      }
      await bridge.stop();
      expect(auth.kill).not.toHaveBeenCalled();
    },
  );
});
