import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawn: mocks.spawn }));
vi.mock("electron", () => ({ app: { getPath: () => "/unused/github-status", isPackaged: false }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ listProviderKeys: () => [], decryptProviderKeys: () => { throw new Error("Unexpected credential read"); } }));

import { githubStatus } from "../src/main/daemon/cli.js";
import { parseGitHubAuthStatus, safeGitHubStatusError } from "../src/main/githubStatus.js";

const entry = (overrides: object = {}) => ({ host: "github.com", login: "fixture-account", active: true, state: "success", ...overrides });
const status = (entries: unknown[]) => JSON.stringify({ hosts: { "github.com": entries } });
const fakeCommand = (stdout = "", stderr = "", code = 0, error?: Error) => {
  mocks.spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: null, exitCode: null, signalCode: null, kill: vi.fn() });
    queueMicrotask(() => {
      if (error) { child.emit("error", error); return; }
      child.stdout.emit("data", Buffer.from(stdout));child.stderr.emit("data", Buffer.from(stderr));child.emit("close", code);
    });
    return child;
  });
};

beforeEach(() => { mocks.spawn.mockReset();vi.stubEnv("OPENAI_API_KEY", "synthetic-provider-secret"); });
afterEach(() => vi.unstubAllEnvs());

describe("GitHub CLI status contract", () => {
  it("requests JSON for only the active github.com account without requesting tokens", async () => {
    fakeCommand(status([entry()]));
    await expect(githubStatus()).resolves.toEqual({ installed: true, account: "fixture-account", detail: "Signed in to GitHub" });
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = mocks.spawn.mock.calls[0]!;
    expect(command).toBe("gh");expect(args).toEqual(["auth", "status", "--hostname", "github.com", "--active", "--json", "hosts"]);
    expect(options.env.OPENAI_API_KEY).toBeUndefined();expect(options.stdio[0]).toBe("ignore");
  });

  it("selects the active successful account even when an inactive one appears first", async () => {
    fakeCommand(status([entry({ login: "old-account", active: false }), entry({ login: "current-account" })]));
    await expect(githubStatus()).resolves.toMatchObject({ account: "current-account" });
  });

  it("does not use inactive success to hide an active-account failure", async () => {
    fakeCommand(status([entry({ login: "old-account", active: false }), entry({ state: "error", error: "HTTP 401: Bad credentials fixture-secret" })]));
    await expect(githubStatus()).rejects.toThrow("GitHub authentication failed. Run gh auth login and refresh.");
  });

  it("ignores inactive failure when the selected account is authenticated", async () => {
    fakeCommand(status([entry({ active: false, state: "error", error: "fixture-secret" }), entry({ login: "selected-account" })]));
    await expect(githubStatus()).resolves.toMatchObject({ account: "selected-account" });
  });

  it.each(["managed_user", "github-actions[bot]"])("preserves a valid managed or bot account: %s", (login) => {
    expect(parseGitHubAuthStatus(status([entry({ login })])).account).toBe(login);
  });

  it.each([JSON.stringify({ hosts: {} }), status([])])("returns signed-out status with account omitted for empty inventory %#", async (output) => {
    fakeCommand(output);
    const result = await githubStatus();
    expect(result).toEqual({ installed: true, detail: "Not signed in to GitHub" });expect(result).not.toHaveProperty("account");
  });

  it.each([
    "You are not logged into any GitHub hosts. To log in, run: gh auth login",
    "You are not logged into any accounts on github.com",
  ])("recognizes an explicit signed-out CLI response: %s", async (stderr) => {
    fakeCommand("", stderr, 1);
    await expect(githubStatus()).resolves.toEqual({ installed: true, detail: "Not signed in to GitHub" });
  });

  it("does not mistake a substring of a real failure for signed-out status", async () => {
    fakeCommand("", "You are not logged into any accounts on github.com\npermission denied fixture-secret", 1);
    await expect(githubStatus()).rejects.toThrow("Check file permissions");
  });

  it("distinguishes missing gh from an installed command/config failure", async () => {
    fakeCommand("", "", 0, Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT", syscall: "spawn gh" }));
    await expect(githubStatus()).resolves.toEqual({ installed: false, detail: "GitHub CLI (gh) is not installed" });
    fakeCommand("", "open config: ENOENT fixture-secret", 1);
    await expect(githubStatus()).rejects.toThrow("Could not check GitHub status");
  });

  it("does not export token fields or token lines from a successful response", async () => {
    fakeCommand(status([entry({ token: "github_pat_fixture_only", tokenSource: "fixture-source", scopes: "fixture-scope" })]), "Token: arbitrary-sensitive-value");
    const result = JSON.stringify(await githubStatus());
    expect(result).not.toMatch(/github_pat|sensitive|fixture-source|fixture-scope|Token/);
  });

  it.each([
    "not JSON fixture-secret", "null", "[]", "{}", '{"hosts":null}', '{"hosts":[]}',
    '{"hosts":{"github.com":{}}}', status([null]), status([entry({ active: "true" })]),
    status([entry({ host: "other.test" })]), status([entry({ state: "unknown" })]),
    status([entry({ login: "" })]), status([entry({ login: "account\nToken: fixture-secret" })]),
  ])("rejects malformed output %# without exposing raw output", async (output) => {
    fakeCommand(output);
    await expect(githubStatus()).rejects.toThrow("GitHub CLI returned an invalid account status.");
  });

  it.each([{ entries: [entry({ active: false })] }, { entries: [entry(), entry({ login: "other-account" })] }])("rejects absent/ambiguous active identity %#", async ({ entries }) => {
    fakeCommand(status(entries));
    await expect(githubStatus()).rejects.toThrow("GitHub CLI did not report one active account.");
  });

  it("treats JSON timeout as failure despite a zero CLI exit code", async () => {
    fakeCommand(status([entry({ state: "timeout", error: "fixture-secret" })]));
    await expect(githubStatus()).rejects.toThrow("GitHub status check timed out");
  });

  it.each([
    ["unknown flag: --json", "Update GitHub CLI"], ["gh auth timed out", "timed out"],
    ["dial tcp: no such host", "Check the network"], ["HTTP 403: Forbidden", "Check account access"],
    ["HTTP 429: rate limit", "rate limit reached"], ["Permission denied", "Check file permissions"],
    ["unknown failure", "Could not check GitHub status"],
  ])("surfaces actual CLI error safely: %s", async (message, expected) => {
    fakeCommand("", `${message}\nToken: arbitrary-sensitive-value\nAuthorization: Bearer github_pat_fixture_only`, 1);
    const error = await githubStatus().catch((value: Error) => value);
    expect(error).toBeInstanceOf(Error);expect((error as Error).message).toContain(expected);
    expect((error as Error).message).not.toMatch(/arbitrary-sensitive-value|github_pat_fixture_only|Authorization|Token:/);
  });

  it("uses a closed fallback for arbitrary diagnostics", () => {
    expect(safeGitHubStatusError({ token: "fixture-secret" })).toBe("Could not check GitHub status. Run gh auth status in a terminal for details.");
    expect(safeGitHubStatusError(new Error("fixture-secret"))).not.toContain("fixture-secret");
  });
});
