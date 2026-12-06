import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  LinuxKeyring,
  linuxKeyringAvailable,
  runSecretTool,
  secretToolPath,
  type SecretToolResult,
  type SecretToolRunner,
} from "./linuxKeyring.js";

const ok = (stdout = ""): SecretToolResult => ({ status: 0, stdout, stderr: "" });
const noMatch: SecretToolResult = { status: 1, stdout: "", stderr: "" };

/** A stand-in for secret-tool that keeps items in memory and records each call. */
function fakeTool(): { run: SecretToolRunner; calls: { args: readonly string[]; input: string | undefined }[]; items: Map<string, string> } {
  const items = new Map<string, string>();
  const calls: { args: readonly string[]; input: string | undefined }[] = [];
  const run: SecretToolRunner = (args, input) => {
    calls.push({ args, input });
    const [verb, ...rest] = args;
    const attributes = rest.filter((argument) => !argument.startsWith("--")).join(" ");
    if (verb === "store") {
      items.set(attributes, input ?? "");
      return ok();
    }
    if (verb === "lookup") {
      const value = items.get(attributes);
      return value === undefined ? noMatch : ok(value);
    }
    if (verb === "clear") {
      // Like the real tool: clearing nothing exits 1 without a message.
      return items.delete(attributes) ? ok() : noMatch;
    }
    return { status: 2, stdout: "", stderr: "usage" };
  };
  return { run, calls, items };
}

describe("the Linux keyring adapter", () => {
  it("stores a secret through stdin and reads the same value back", () => {
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    keyring.set("svc", "acct", "c2VjcmV0");
    expect(keyring.get("svc", "acct")).toBe("c2VjcmV0");

    const store = tool.calls[0]!;
    expect(store.args).toEqual(["store", "--label=Test item", "service", "svc", "account", "acct"]);
    expect(store.input).toBe("c2VjcmV0");
    // The secret travels on stdin only.
    for (const call of tool.calls) expect(call.args.join(" ")).not.toContain("c2VjcmV0");
  });

  it("reports an item that is not there as undefined, not as an error", () => {
    const keyring = new LinuxKeyring("Test item", fakeTool().run);
    expect(keyring.get("svc", "missing")).toBeUndefined();
  });

  it("throws when the keyring answers with an error instead of guessing the item is gone", () => {
    const locked: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "secret-tool: Cannot unlock" });
    expect(() => new LinuxKeyring("Test item", locked).get("svc", "acct")).toThrowError(/could not be read/);
    const crashed: SecretToolRunner = () => ({ status: null, stdout: "", stderr: "", error: new Error("ETIMEDOUT") });
    expect(() => new LinuxKeyring("Test item", crashed).get("svc", "acct")).toThrowError(/could not be read/);
  });

  it("refuses a store that the keyring did not really keep", () => {
    const tool = fakeTool();
    const forgetful: SecretToolRunner = (args, input) => (args[0] === "store" ? ok() : tool.run(args, input));
    expect(() => new LinuxKeyring("Test item", forgetful).set("svc", "acct", "c2VjcmV0")).toThrowError(/did not keep/);

    const mangling: SecretToolRunner = (args, input) =>
      args[0] === "store" ? tool.run(args, `${input ?? ""}x`) : tool.run(args, input);
    expect(() => new LinuxKeyring("Test item", mangling).set("svc", "acct", "c2VjcmV0")).toThrowError(/did not keep/);
  });

  it("refuses a failed store, and values it could not store faithfully", () => {
    const failing: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "no keyring" });
    expect(() => new LinuxKeyring("Test item", failing).set("svc", "acct", "c2VjcmV0")).toThrowError(/could not store/);
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    expect(() => keyring.set("svc", "acct", "")).toThrowError(/could not store/);
    expect(() => keyring.set("svc", "acct", "two\nlines")).toThrowError(/could not store/);
    expect(tool.calls).toHaveLength(0);
  });

  it("deletes an item, and treats one that is already gone as deleted", () => {
    const tool = fakeTool();
    const keyring = new LinuxKeyring("Test item", tool.run);
    keyring.set("svc", "acct", "c2VjcmV0");
    keyring.delete("svc", "acct");
    expect(keyring.get("svc", "acct")).toBeUndefined();
    keyring.delete("svc", "acct");
    const failing: SecretToolRunner = () => ({ status: 1, stdout: "", stderr: "secret-tool: no keyring" });
    expect(() => new LinuxKeyring("Test item", failing).delete("svc", "acct")).toThrowError(/could not delete/);
  });
});

describe("whether a keyring can be reached", () => {
  const installed = (path: string): boolean => path === "/usr/bin/secret-tool";
  const bus = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };

  it("needs Linux, the tool, and a session bus", () => {
    expect(linuxKeyringAvailable("linux", bus, [], installed)).toBe(true);
    expect(linuxKeyringAvailable("darwin", bus, [], installed)).toBe(false);
    expect(linuxKeyringAvailable("win32", bus, [], installed)).toBe(false);
    expect(linuxKeyringAvailable("linux", bus, [], () => false)).toBe(false);
    expect(linuxKeyringAvailable("linux", {}, [], installed)).toBe(false);
  });

  it("finds the session bus by its usual socket when the address is not exported", () => {
    const withSocket = (path: string): boolean => installed(path) || path === "/run/user/1000/bus";
    expect(linuxKeyringAvailable("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, [], withSocket)).toBe(true);
    expect(linuxKeyringAvailable("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, [], installed)).toBe(false);
  });

  it("stays away from the real keyring in a copy started with a mock keychain", () => {
    expect(linuxKeyringAvailable("linux", bus, ["electron", ".", "--use-mock-keychain"], installed)).toBe(false);
    expect(linuxKeyringAvailable("linux", bus, ["electron", ".", "--use-mock-keychain=1"], installed)).toBe(false);
  });

  it("only looks for the tool in fixed system locations", () => {
    expect(secretToolPath((path) => path === "/home/someone/bin/secret-tool")).toBeNull();
    expect(secretToolPath(installed)).toBe("/usr/bin/secret-tool");
  });
});

/**
 * Talks to the real keyring of the session running the tests, so it only runs
 * when asked: `AGENC_TEST_REAL_KEYRING=1 npx vitest run src/main/linuxKeyring.test.ts`.
 * It writes one throwaway item under a random name and removes it again.
 */
describe.skipIf(process.env.AGENC_TEST_REAL_KEYRING !== "1" || !linuxKeyringAvailable())(
  "the Linux keyring adapter against the real keyring",
  () => {
    it("keeps a secret, hands the same bytes back, and forgets it when told to", () => {
      const keyring = new LinuxKeyring("AgenC keyring self-test (safe to delete)", runSecretTool);
      const service = `ai.tetsuo.agenc.desktop.selftest.${randomBytes(8).toString("hex")}`;
      const secret = randomBytes(32).toString("base64");
      expect(keyring.get(service, "probe")).toBeUndefined();
      try {
        keyring.set(service, "probe", secret);
        expect(keyring.get(service, "probe")).toBe(secret);
        // Storing again replaces the item instead of adding a second one.
        const replacement = randomBytes(32).toString("base64");
        keyring.set(service, "probe", replacement);
        expect(keyring.get(service, "probe")).toBe(replacement);
      } finally {
        keyring.delete(service, "probe");
      }
      expect(keyring.get(service, "probe")).toBeUndefined();
      // Deleting something that is not there is not an error.
      keyring.delete(service, "probe");
    });
  },
);
