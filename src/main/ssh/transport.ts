import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { posix, win32 } from "node:path";
import { z } from "zod";
import type { AgencTransport } from "../../vendor/agenc-sdk/client.js";
import type { AgencDaemonMethod, AgencDaemonRequest, AgencDaemonResponse, JsonObject, RequestId } from "../../vendor/agenc-sdk/protocol.js";
import type { SshHostInput } from "../../shared/ssh.js";

export const sshHostInput = z.object({
  label: z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/u),
  // Literal OpenSSH alias or user@hostname, never options, a URL, or shell syntax.
  target: z.string().max(320).regex(/^(?:[A-Za-z_][A-Za-z0-9_-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/u),
  port: z.number().int().min(1).max(65535).optional(),
  coreHome: z.string().min(1).max(4096).refine(value => Buffer.byteLength(value) <= 4096 && Buffer.from(value, "utf8").toString("utf8") === value && !/[\x00-\x1f\x7f]/u.test(value)
    && !/^[\\/]{2}[?.][\\/]/u.test(value)
    && (posix.isAbsolute(value) || (win32.isAbsolute(value) && (/^[A-Za-z]:[\\/]/u.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/u.test(value)))), "Use an absolute remote Core home path").optional(),
}).strict();
export type SshSpawn = typeof spawn;
export function sshArguments(host: SshHostInput): string[] {
  const checked = sshHostInput.parse(host);
  return ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no",
    "-o", "ClearAllForwardings=yes", "-o", "PermitLocalCommand=no", "-o", "RemoteCommand=none",
    "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2",
    ...(checked.port ? ["-p", String(checked.port)] : []), "--", checked.target, "agenc", "daemon", "proxy", "--stdio",
    ...(checked.coreHome ? ["--home-b64", Buffer.from(checked.coreHome, "utf8").toString("base64url")] : [])];
}
export function sshEnvironment(source: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "SSH_AUTH_SOCK", "SystemRoot", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "PROGRAMDATA"]) {
    const sourceKey = platform === "win32" ? Object.keys(source).find(name => name.toLowerCase() === key.toLowerCase()) : key;
    if (sourceKey && source[sourceKey] !== undefined) env[sourceKey] = source[sourceKey];
  }
  return env;
}
export function sshFailure(stderr: string): string {
  if (/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No .* host key is known/iu.test(stderr)) return "SSH_HOST_KEY";
  if (/Permission denied|authentication failed/iu.test(stderr)) return "SSH_AUTH";
  if (/SSH_PROXY_DAEMON_UNAVAILABLE/iu.test(stderr)) return "SSH_CORE_OFFLINE";
  if (/SSH_PROXY_FRAME_LIMIT|SSH_PROXY_BUFFER_LIMIT/iu.test(stderr)) return "SSH_MESSAGE_LIMIT";
  if (/not found|not recognized|No such file|usage:.*daemon/iu.test(stderr)) return "SSH_CORE_VERSION";
  return "SSH_DISCONNECTED";
}

const MAX_LINE = 1024 * 1024;
export class SshTransport implements AgencTransport {
  #child: ChildProcessWithoutNullStreams;
  #pending = new Map<RequestId, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> | null }>();
  #closed = false;
  #buffer = "";
  #stderr = "";
  #decoder = new StringDecoder("utf8");
  constructor(host: SshHostInput, private readonly onNotification: (value: JsonObject) => void,
    private readonly onClose: (code: string) => void,
    options: { spawn?: SshSpawn; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}) {
    const child = (options.spawn ?? spawn)((options.platform ?? process.platform) === "win32" ? "ssh.exe" : "ssh", sshArguments(host), {
      shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: sshEnvironment(options.env ?? process.env, options.platform),
    }) as ChildProcessWithoutNullStreams;
    this.#child = child;
    child.stdout.on("data", (chunk: Buffer) => this.#read(this.#decoder.write(chunk)));
    child.stderr.on("data", (chunk: Buffer) => { this.#stderr = (this.#stderr + chunk.toString("utf8")).slice(-4096); });
    child.once("error", () => this.#fail("SSH_UNAVAILABLE"));
    child.once("close", () => this.#fail(sshFailure(this.#stderr)));
    child.stdin.on("error", () => this.#fail("SSH_DISCONNECTED"));
    child.stdout.on("error", () => this.#fail("SSH_DISCONNECTED"));
  }
  #read(chunk: string): void {
    this.#buffer += chunk;
    let newline: number;
    while (!this.#closed && (newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, newline); this.#buffer = this.#buffer.slice(newline + 1);
      if (Buffer.byteLength(line) > MAX_LINE) { this.#fail("SSH_MESSAGE_LIMIT"); return; }
      let value: JsonObject;
      try { value = JSON.parse(line) as JsonObject; } catch { this.#fail("SSH_CORE_VERSION"); return; }
      if (!value || typeof value !== "object" || Array.isArray(value) || value.jsonrpc !== "2.0") { this.#fail("SSH_CORE_VERSION"); return; }
      if (typeof value.id === "string" || typeof value.id === "number") {
        const pending = this.#pending.get(value.id);
        if (!pending) continue;
        this.#pending.delete(value.id); if (pending.timer) clearTimeout(pending.timer); pending.resolve(value);
      } else if (typeof value.method === "string") this.onNotification(value);
    }
    if (Buffer.byteLength(this.#buffer) > MAX_LINE) this.#fail("SSH_MESSAGE_LIMIT");
  }
  request<M extends AgencDaemonMethod>(request: AgencDaemonRequest<M>): Promise<AgencDaemonResponse<M>> {
    if (this.#closed) return Promise.reject(new Error("SSH_DISCONNECTED"));
    if (this.#pending.size >= 64 || this.#pending.has(request.id)) return Promise.reject(new Error("SSH_BUSY"));
    const line = JSON.stringify(request) + "\n";
    if (Buffer.byteLength(line) > MAX_LINE || this.#child.stdin.writableLength + Buffer.byteLength(line) > 4 * MAX_LINE) return Promise.reject(new Error("SSH_MESSAGE_LIMIT"));
    return new Promise((resolve, reject) => {
      const timer = request.method === "message.send" ? null : setTimeout(() => { this.#pending.delete(request.id); reject(new Error("SSH_TIMEOUT")); }, 30_000);
      timer?.unref();
      this.#pending.set(request.id, { resolve: (value) => resolve(value as AgencDaemonResponse<M>), reject, timer });
      this.#child.stdin.write(line, (error) => { if (error) this.#fail("SSH_DISCONNECTED"); });
    });
  }
  #fail(code: string): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) { if (pending.timer) clearTimeout(pending.timer); pending.reject(new Error(code)); }
    this.#pending.clear(); this.#stderr = ""; this.#buffer = "";
    this.#child.kill();
    this.onClose(code);
  }
  async close(): Promise<void> { this.#fail("SSH_DISCONNECTED"); }
}
