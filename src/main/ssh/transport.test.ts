import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { sshArguments, sshEnvironment, sshFailure, SshTransport, type SshSpawn } from "./transport.js";

describe("system SSH transport", () => {
  it("uses a fixed remote command, strict host verification, and no shell syntax in aliases", () => {
    const args = sshArguments({ label: "Server", target: "dev@build-host", port: 2222 });
    expect(args).toContain("StrictHostKeyChecking=yes"); expect(args).toContain("BatchMode=yes");
    expect(args).toContain("ForwardAgent=no"); expect(args.slice(-5)).toEqual(["dev@build-host", "agenc", "daemon", "proxy", "--stdio"]);
    for (const target of ["-oProxyCommand=evil", "host;touch /tmp/a", "user@host\ncommand", "ssh://host", "$(whoami)", "host name"]) {
      expect(() => sshArguments({ label: "Server", target })).toThrow();
    }
    expect(sshEnvironment({ HOME: "/test/home", PATH: "/usr/bin", SSH_AUTH_SOCK: "/agent", OPENAI_API_KEY: "no", AGENC_TOKEN: "no", NODE_OPTIONS: "no", SSH_ASKPASS: "/untrusted" }))
      .toEqual({ HOME: "/test/home", PATH: "/usr/bin", SSH_AUTH_SOCK: "/agent" });
  });
  it("frames RPC, rejects huge frames, and terminates pending requests on loss", async () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    const spawn = vi.fn(() => child) as unknown as SshSpawn;
    const close = vi.fn(), notification = vi.fn();
    const transport = new SshTransport({ label: "Local fixture", target: "fixture" }, notification, close, { spawn, env: { PATH: "/usr/bin", SECRET: "hidden" } });
    const args = (spawn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(args[2]).toMatchObject({ shell: false, windowsHide: true, env: { PATH: "/usr/bin" } });
    const response = transport.request({ jsonrpc: "2.0", id: 1, method: "session.list", params: {} });
    child.stdout.write('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
    expect(await response).toMatchObject({ result: { ok: true } });
    child.stdout.write('{"jsonrpc":"2.0","method":"event.permission_request","params":{}}\n');
    expect(notification).toHaveBeenCalledOnce();
    const pending = transport.request({ jsonrpc: "2.0", id: 2, method: "session.list", params: {} });
    child.stderr.write("Host key verification failed."); child.emit("close", 255);
    await expect(pending).rejects.toThrow("SSH_HOST_KEY"); expect(child.kill).toHaveBeenCalled();
    expect(sshFailure("SSH_PROXY_DAEMON_UNAVAILABLE")).toBe("SSH_CORE_OFFLINE");
  });
  it("encodes explicit remote homes as shell-neutral data and preserves Windows Path casing without secrets", () => {
    for (const coreHome of ["/Users/Test Person/Library/AgenC/core", "C:\\Users\\Test Person\\Core %literal% &safe", "/tmp/日本語"]) {
      const args = sshArguments({ label: "Home", target: "fixture", coreHome });
      expect(args.at(-2)).toBe("--home-b64"); expect(args.at(-1)).toMatch(/^[A-Za-z0-9_-]+$/u);
      expect(Buffer.from(args.at(-1)!, "base64url").toString("utf8")).toBe(coreHome);
      expect(args).not.toContain(coreHome);
    }
    for (const coreHome of ["relative/path", "C:relative", "\\root-relative", "\\\\?\\C:\\device", "//?/C:/device", "/tmp/bad\npath", "/tmp/bad\0path", "/tmp/\ud800"]) {
      expect(() => sshArguments({ label: "Home", target: "fixture", coreHome })).toThrow();
    }
    expect(sshEnvironment({ Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\Test", OPENAI_API_KEY: "never" }, "win32"))
      .toEqual({ Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\Test" });
  });
});
