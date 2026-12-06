import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { AgencClient, type AgencTransport } from "../../vendor/agenc-sdk/client.js";
import { isJsonObject, type JsonObject } from "../../vendor/agenc-sdk/protocol.js";
import type { SshApproval, SshHost, SshHostInput, SshSession, SshTranscript } from "../../shared/ssh.js";
import { sshHostInput, SshTransport } from "./transport.js";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const reference = z.object({ hostId: z.string().uuid(), sessionId: id }).strict();
const storedHost = sshHostInput.extend({ id: z.string().uuid() });
const transcript = z.object({ sessionId: id, messages: z.array(z.object({ role: z.string().max(32), text: z.string().max(1024 * 1024), clientMessageId: z.string().optional() })).max(10000), activeTurn: z.object({ turnId: id }).optional() });
type TransportFactory = (host: SshHostInput, notification: (value: JsonObject) => void, close: (code: string) => void) => AgencTransport;
interface LiveHost { client: AgencClient; transport: AgencTransport; approvals: Map<string, SshApproval>; selectedSessionId: string | null;
  notify: (message: JsonObject) => void; turns: Map<string, AgencClient> }

/** Isolated remote clients; never changes the Desktop's local daemon connection. */
export class SshManager {
  #hosts = new Map<string, SshHost>();
  #live = new Map<string, LiveHost>();
  #connecting = new Map<string, Promise<SshHost>>();
  #generations = new Map<string, number>();
  #saveChain: Promise<void> = Promise.resolve();
  #ready: Promise<void>;
  constructor(private readonly catalogPath: string, private readonly factory: TransportFactory = (host, notify, close) => new SshTransport(host, notify, close)) {
    this.#ready = this.#load();
  }
  async #load(): Promise<void> {
    let raw: string;
    try { raw = await readFile(this.catalogPath, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw new Error("SSH_CATALOG_UNAVAILABLE"); }
    try {
      if (Buffer.byteLength(raw) > 262144) throw new Error();
      for (const host of z.array(storedHost).max(16).parse(JSON.parse(raw))) this.#hosts.set(host.id, { ...host, status: "disconnected", error: null });
    } catch { throw new Error("SSH_CATALOG_UNAVAILABLE"); }
  }
  async #save(): Promise<void> {
    const values = [...this.#hosts.values()].map(({ id, label, target, port, coreHome }) => ({ id, label, target, ...(port ? { port } : {}), ...(coreHome ? { coreHome } : {}) }));
    const save = this.#saveChain.then(async () => {
      await mkdir(dirname(this.catalogPath), { recursive: true });
      const temporary = `${this.catalogPath}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(values, null, 2), { mode: 0o600 });
      await rename(temporary, this.catalogPath);
    });
    this.#saveChain = save.catch(() => {});
    await save;
  }
  async list(): Promise<SshHost[]> { await this.#ready; return [...this.#hosts.values()].map((host) => ({ ...host })); }
  async add(input: unknown): Promise<SshHost> {
    await this.#ready; const parsed = sshHostInput.parse(input);
    if (this.#hosts.size >= 16) throw new Error("SSH_HOST_LIMIT");
    if ([...this.#hosts.values()].some((host) => host.target === parsed.target && host.port === parsed.port && host.coreHome === parsed.coreHome)) throw new Error("SSH_HOST_EXISTS");
    const host: SshHost = { ...parsed, id: randomUUID(), status: "disconnected", error: null };
    this.#hosts.set(host.id, host);
    try { await this.#save(); } catch { this.#hosts.delete(host.id); throw new Error("SSH_CATALOG_UNAVAILABLE"); }
    return { ...host };
  }
  #host(hostId: string): SshHost {
    z.string().uuid().parse(hostId); const host = this.#hosts.get(hostId);
    if (!host) throw new Error("SSH_HOST_MISSING"); return host;
  }
  async connect(hostId: string): Promise<SshHost> {
    await this.#ready;
    const host = this.#host(hostId);
    if (this.#connecting.has(hostId)) return this.#connecting.get(hostId)!;
    if (host.status === "connected" && this.#live.has(hostId)) return { ...host };
    const generation = (this.#generations.get(hostId) ?? 0) + 1; this.#generations.set(hostId, generation);
    host.status = "connecting"; host.error = null;
    const operation = (async () => {
      let live: LiveHost | undefined;
      const notification = (message: JsonObject): void => {
        if (this.#generations.get(hostId) !== generation || !live) return;
        live.client.dispatchNotification(message);
        const params = message.params;
        if (!isJsonObject(params) || typeof params.requestId !== "string" || typeof params.sessionId !== "string") return;
        if (message.method === "event.permission_request") {
          if (live.approvals.size >= 64) return;
          live.approvals.set(params.requestId, { requestId: params.requestId, sessionId: params.sessionId,
            toolName: typeof params.toolName === "string" ? params.toolName.slice(0, 200) : "Tool permission",
            reason: typeof params.reason === "string" ? params.reason.slice(0, 2000) : "",
            input: JSON.stringify(params.input ?? {}).slice(0, 12000) });
        } else if (["event.tool_result", "event.permission_resolved"].includes(String(message.method))) live.approvals.delete(params.requestId);
      };
      const transport = this.factory({ label: host.label, target: host.target, ...(host.port ? { port: host.port } : {}), ...(host.coreHome ? { coreHome: host.coreHome } : {}) }, notification, (code) => {
        if (this.#generations.get(hostId) !== generation) return;
        // Losing the control connection must not orphan long-running SSH turn children.
        if (live) for (const turn of live.turns.values()) void turn.close().catch(() => {});
        host.status = "error"; host.error = code; this.#live.delete(hostId);
      });
      const client = new AgencClient({ transport, clientName: "agenc-desktop-ssh" });
      live = { client, transport, approvals: new Map(), selectedSessionId: null, notify: notification, turns: new Map() };
      this.#live.set(hostId, live);
      try {
        await client.initialize();
        if (this.#generations.get(hostId) !== generation) { await client.close(); throw new Error("SSH_CANCELLED"); }
        this.#live.set(hostId, live); host.status = "connected"; host.error = null;
        return { ...host };
      } catch (error) {
        await client.close().catch(() => {});
        if (this.#generations.get(hostId) === generation) { host.status = "error"; host.error = error instanceof Error && /^SSH_[A-Z_]+$/u.test(error.message) ? error.message : "SSH_CORE_VERSION"; }
        return { ...host };
      }
    })().catch(() => {
      if (this.#generations.get(hostId) === generation) { host.status = "error"; host.error = "SSH_UNAVAILABLE"; }
      return { ...host };
    }).finally(() => { if (this.#connecting.get(hostId) === operation) this.#connecting.delete(hostId); });
    this.#connecting.set(hostId, operation); return operation;
  }
  async disconnect(hostId: string): Promise<SshHost> {
    await this.#ready; const host = this.#host(hostId);
    this.#generations.set(hostId, (this.#generations.get(hostId) ?? 0) + 1);
    this.#connecting.delete(hostId);
    const live = this.#live.get(hostId); this.#live.delete(hostId);
    if (live) await Promise.all([live.client.close(), ...[...live.turns.values()].map((client) => client.close())]);
    host.status = "disconnected"; host.error = null; return { ...host };
  }
  async delete(hostId: string): Promise<void> {
    await this.disconnect(hostId); const host = this.#host(hostId); this.#hosts.delete(hostId);
    try { await this.#save(); } catch { this.#hosts.set(hostId, host); throw new Error("SSH_CATALOG_UNAVAILABLE"); }
  }
  #client(hostId: string): LiveHost { const host = this.#host(hostId); const live = this.#live.get(hostId); if (!live || host.status !== "connected") throw new Error("SSH_DISCONNECTED"); return live; }
  async sessions(hostId: string): Promise<{ sessions: SshSession[] }> {
    const value = await this.#client(hostId).client.request("session.list", { limit: 100 });
    // This transport speaks raw local daemon RPC, not the browser gateway's
    // normalized summary. SessionSummary stores its workspace in cwd.
    const result = z.object({ sessions: z.array(z.object({ sessionId: id, title: z.unknown().optional(),
      cwd: z.string().max(4096).optional(), status: z.string().max(80),
      metadata: z.object({ title: z.unknown().optional() }).optional() })).max(100) }).parse(value);
    return { sessions: result.sessions.map(session => ({ sessionId: session.sessionId,
      title: typeof session.title === "string" ? session.title.slice(0, 2000)
        : typeof session.metadata?.title === "string" ? session.metadata.title.slice(0, 2000) : `Task ${session.sessionId.slice(0, 24)}`,
      workspaceId: session.cwd ?? "No workspace", status: session.status })) };
  }
  async transcript(input: unknown): Promise<SshTranscript> {
    const { hostId, sessionId } = reference.parse(input), live = this.#client(hostId);
    if (live.selectedSessionId !== sessionId) {
      if (live.selectedSessionId) await live.client.request("session.detach", { sessionId: live.selectedSessionId }).catch(() => {});
      await live.client.request("session.attach", { sessionId }); live.selectedSessionId = sessionId;
    }
    const result = transcript.parse(await live.client.request("session.transcript.v2", { sessionId }));
    return { sessionId: result.sessionId, messages: result.messages, activeTurnId: result.activeTurn?.turnId ?? null };
  }
  async send(input: unknown): Promise<void> {
    const body = reference.extend({ text: z.string().trim().min(1).max(64_000), clientMessageId: z.string().uuid() }).parse(input);
    const live = this.#client(body.hostId), host = this.#host(body.hostId);
    if (live.turns.has(body.sessionId) || live.turns.size >= 4) throw new Error("SSH_BUSY");
    // Core serializes the normal lane. A turn therefore gets its own SSH connection, leaving
    // transcript, approval and cancel traffic available on the host's control client.
    const transport = this.factory({ label: host.label, target: host.target, ...(host.port ? { port: host.port } : {}), ...(host.coreHome ? { coreHome: host.coreHome } : {}) }, live.notify, () => {});
    const client = new AgencClient({ transport, clientName: "agenc-desktop-ssh-turn" });
    live.turns.set(body.sessionId, client);
    try {
      await client.initialize();
      if (this.#live.get(body.hostId) !== live) throw new Error("SSH_DISCONNECTED");
      await client.request("session.attach", { sessionId: body.sessionId });
      await client.request("message.send", { sessionId: body.sessionId, content: body.text, clientMessageId: body.clientMessageId, ifBusy: "reject" });
    } finally { live.turns.delete(body.sessionId); await client.close(); }
  }
  async cancel(input: unknown): Promise<void> { const body = reference.parse(input); await this.#client(body.hostId).client.request("session.cancelTurn", { sessionId: body.sessionId }); }
  async approvals(hostId: string): Promise<SshApproval[]> { return [...this.#client(hostId).approvals.values()]; }
  async approve(input: unknown): Promise<void> {
    const body = reference.extend({ requestId: id, allow: z.boolean() }).parse(input), live = this.#client(body.hostId);
    const pending = live.approvals.get(body.requestId);
    if (!pending || pending.sessionId !== body.sessionId) throw new Error("SSH_APPROVAL_EXPIRED");
    if (body.allow) await live.client.request("tool.approve", { sessionId: body.sessionId, requestId: body.requestId, scope: "once" });
    else await live.client.request("tool.deny", { sessionId: body.sessionId, requestId: body.requestId, reason: "Denied in Desktop SSH connection" });
    live.approvals.delete(body.requestId);
  }
  async close(): Promise<void> { await this.#ready; await Promise.all([...this.#hosts.keys()].map((hostId) => this.disconnect(hostId))); }
}
