/** Owner-selected connections. Each installation proves possession of its Ed25519 key
 * before a temporary MCP binding can act as its selected wallet agent. */
import { createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { execFile } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { MarketToolHost } from "../../market/marketTools.js";
import type { MarketOnlyBindingHandle } from "../../browserMcp.js";
import { isRetiredAgent, type MarketConnectionsState, type MarketConnectResult } from "../../../shared/outsideAgents.js";
import type { BridgeCommand } from "../harnesses.js";
import {
  CONNECT_AGENT_IDS, CONNECT_AGENTS, cannotConnect, isConnectAgentId, type ConnectAgentDetection, type ConnectAgentId, type McpRemoval,
} from "./agentRegistry.js";
import {
  cliCommandEnv, commandFailure, connectCommand, connectSentence, disconnectCommand, disconnectSentence,
  externalBridgeCommand, type CliCommand,
} from "./connectCommands.js";
import { removeEntryFromJsonFile, undoFileChange, type FileChange } from "./configFileEdit.js";

import { clearLeaving } from "./leaving.js";

export const CONNECT_DIR = "market-connect";
export const NOT_CONNECTED_MESSAGE = "Connect this agent in AgenC Desktop's Market first.";
/** Said for a connection an earlier AgenC Desktop made, before it gave each connected agent its own key. */
export const RECONNECT_REASON = "AgenC Desktop now gives each connected agent its own key. Connect again to keep using Market from this agent.";
export const RECONNECT_MESSAGE = "Connect this agent again in AgenC Desktop's Market. AgenC Desktop now gives each connected agent its own key.";
/** At most this many live bridges per agent (one per open window of its app is plenty). */
const MAX_LIVE_PER_AGENT = 16;
/** "Last used" is written to disk at most this often per agent. */
const LAST_USED_WRITE_MS = 30_000;
const DETECT_CACHE_MS = 60_000;

interface StoredAgent { readonly brokerNetwork?: string; readonly connectedAt: number; readonly lastUsedAt: number | null; readonly installation: string; readonly publicKey: string }
/** A settings-file change Desktop made itself on Disconnect, kept so the person can put it back. */
interface StoredUndo extends FileChange { readonly connectedAt: number; readonly installation?: string; readonly publicKey?: string }
/** A connection an earlier AgenC Desktop (0.1.15 and before) made with no installation key. It needs Connect again. */
interface LegacyAgent { readonly connectedAt: number; readonly lastUsedAt: number | null }
interface Stored {
  readonly version: 1;
  readonly agents: Partial<Record<ConnectAgentId, StoredAgent>>;
  readonly undo?: Partial<Record<ConnectAgentId, StoredUndo>>;
  readonly legacy?: Partial<Record<ConnectAgentId, LegacyAgent>>;
}

export type RunCommand = (command: CliCommand, env: NodeJS.ProcessEnv) => Promise<{ ok: boolean; output: string }>;

/**
 * Runs an agent's own command: no shell, in the home folder (so a CLI that
 * writes the current folder's project settings writes none), with its prompt's
 * answer on stdin when it asks one, else nothing on stdin.
 */
export const runCliCommand: RunCommand = (command, env) => new Promise(resolve => {
  const child = execFile(command.file, [...command.args], { env, cwd: env.HOME ?? homedir(), timeout: 90_000, maxBuffer: 1024 * 1024 },
    (error, stdout, stderr) => { resolve({ ok: error === null, output: `${stdout}\n${stderr}` }); });
  child.stdin?.end(command.input ?? "");
});

export interface MarketConnectionsDeps {
  readonly pair?: (input: import("./pairedConfig.js").PairInput) => ReturnType<typeof import("./pairedConfig.js").pairConfig>;
  readonly revokePaired?: (id: string, network: string) => Promise<void>;
  readonly attachPaired?: (ticket: string) => Promise<MarketToolHost>;
  readonly userDataPath: string;
  readonly detect: (agent: ConnectAgentId) => Promise<ConnectAgentDetection>;
  /** The bridge as Desktop would start it (its Node, the script, non-secret env). */
  readonly bridge: () => BridgeCommand;
  readonly baseEnv: () => NodeJS.ProcessEnv;
  readonly marketOnlyBinding: (options: { label: string; market: MarketToolHost }) => MarketOnlyBindingHandle;
  /** The agent's own wallet agent (made on first use, budget 0). */
  /**
   * The agent's own wallet connection (made on first use). `place` is "app"
   * for a use from its own app; Connect itself, which only makes the agent's
   * line, passes none, so nothing is noted as a use.
   */
  readonly agentConnection: (agent: ConnectAgentId, place?: "app") => MarketToolHost["agentConnection"];
  readonly run?: RunCommand;
  readonly now?: () => number;
  /** Told whenever the list changes or an agent uses Market. */
  readonly onChange?: () => void;
  readonly log?: (line: string) => void;
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (typeof process.getuid === "function" && stat.uid !== process.getuid())) {
    throw new Error("Unsafe Market connection folder.");
  }
  chmodSync(dir, 0o700);
}

/** Write a small file owner-only, replacing the old one in one step. */
function writePrivate(file: string, content: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export class MarketConnections {
  readonly #deps: MarketConnectionsDeps;
  readonly #dir: string;
  #stored: Stored;
  /** Connections an earlier AgenC Desktop made, shown as needing Connect again. */
  readonly #legacy = new Map<ConnectAgentId, LegacyAgent>();
  /** Live bridges' bindings, per agent, oldest first. */
  readonly #live = new Map<ConnectAgentId, MarketOnlyBindingHandle[]>();
  readonly #lastWritten = new Map<ConnectAgentId, number>();
  readonly #challenges = new Map<string, number>();
  readonly #generations = new Map<string, symbol>();
  #busy: Promise<unknown> = Promise.resolve();
  /** Which agents are installed, asked at most once a minute (the list is read again on every use). */
  readonly #detected = new Map<ConnectAgentId, { at: number; detection: Promise<ConnectAgentDetection> }>();

  constructor(deps: MarketConnectionsDeps) {
    this.#deps = deps;
    this.#dir = join(deps.userDataPath, CONNECT_DIR);
    this.#stored = this.#read();
  }

  get directory(): string { return this.#dir; }

  #now(): number { return (this.#deps.now ?? Date.now)(); }

  #read(): Stored {
    try {
      const parsed = JSON.parse(readFileSync(join(this.#dir, "agents.json"), "utf8")) as { agents?: Record<string, unknown>; undo?: Record<string, unknown>; legacy?: Record<string, unknown> };
      const agents: Partial<Record<ConnectAgentId, StoredAgent>> = {};
      // Kept, not dropped: the person sees why it stopped and Connect again replaces its old entry.
      for (const [id, value] of [...Object.entries(parsed.legacy ?? {}), ...Object.entries(parsed.agents ?? {})]) {
        if (!isConnectAgentId(id) || value === null || typeof value !== "object") continue;
        const { connectedAt, lastUsedAt } = value as { connectedAt?: unknown; lastUsedAt?: unknown };
        const { installation, publicKey } = value as Partial<StoredAgent>;
        if (typeof connectedAt === "number" && (typeof installation !== "string" || typeof publicKey !== "string")) {
          this.#legacy.set(id, { connectedAt, lastUsedAt: typeof lastUsedAt === "number" ? lastUsedAt : null });
        }
      }
      for (const [id, value] of Object.entries(parsed.agents ?? {})) {
        if (!isConnectAgentId(id) || value === null || typeof value !== "object") continue;
        const { connectedAt, lastUsedAt } = value as { connectedAt?: unknown; lastUsedAt?: unknown };
        const { installation, publicKey, brokerNetwork } = value as Partial<StoredAgent>;
        if (typeof connectedAt !== "number" || typeof installation !== "string" || typeof publicKey !== "string") continue;
        agents[id] = { connectedAt, installation, publicKey, brokerNetwork, lastUsedAt: typeof lastUsedAt === "number" ? lastUsedAt : null };
      }
      const undo: Partial<Record<ConnectAgentId, StoredUndo>> = {};
      for (const [id, value] of Object.entries(parsed.undo ?? {})) {
        if (!isConnectAgentId(id) || value === null || typeof value !== "object") continue;
        const entry = value as Partial<StoredUndo>;
        if (typeof entry.file !== "string" || typeof entry.afterSha256 !== "string" || typeof entry.connectedAt !== "number"
          || (entry.backup !== null && typeof entry.backup !== "string")) continue;
        undo[id] = { file: entry.file, backup: entry.backup ?? null, afterSha256: entry.afterSha256, created: entry.created === true,
          connectedAt: entry.connectedAt, installation: entry.installation, publicKey: entry.publicKey };
      }
      return { version: 1, agents, undo };
    } catch {
      return { version: 1, agents: {} };
    }
  }

  #write(): void {
    ensurePrivateDir(this.#dir);
    const legacy = Object.fromEntries([...this.#legacy].filter(([id]) => this.#stored.agents[id] === undefined));
    const stored = Object.keys(legacy).length > 0 ? { ...this.#stored, legacy } : this.#stored;
    writePrivate(join(this.#dir, "agents.json"), `${JSON.stringify(stored, null, 2)}\n`);
  }

  /** Why this agent must be connected again, or null. */
  reconnectReason(agent: ConnectAgentId): string | null {
    if (this.isConnected(agent)) return null;
    const undo = this.#stored.undo?.[agent];
    return this.#legacy.has(agent) || (undo !== undefined && (!undo.installation || !undo.publicKey)) ? RECONNECT_REASON : null;
  }

  pair(input: import("./pairedConfig.js").PairInput) {
    if (!this.#deps.pair) throw new Error("Pairing is unavailable.");
    return this.#deps.pair(input);
  }
  isConnected(agent: ConnectAgentId): boolean { return this.#stored.agents[agent] !== undefined; }

  lastUsedAt(agent: ConnectAgentId): number | null { return this.#stored.agents[agent]?.lastUsedAt ?? null; }

  /** Where the running Desktop's socket is, for the bridges. Not secret. */
  publishSocket(socketPath: string): void {
    ensurePrivateDir(this.#dir);
    clearLeaving(this.#dir);
    writePrivate(join(this.#dir, "desktop.json"), `${JSON.stringify({ version: 1, socket: socketPath, pid: process.pid, startedAt: this.#now() })}\n`);
  }

  /** Desktop is quitting: bridges then answer "Open AgenC Desktop to use Market." */
  unpublishSocket(): void {
    try {
      const file = join(this.#dir, "desktop.json");
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown };
      if (parsed.pid === process.pid) rmSync(file, { force: true });
    } catch { /* nothing published */ }
  }

  #detect(agent: ConnectAgentId, fresh = false): Promise<ConnectAgentDetection> {
    const cached = this.#detected.get(agent);
    if (!fresh && cached !== undefined && this.#now() - cached.at < DETECT_CACHE_MS) return cached.detection;
    const detection = this.#deps.detect(agent);
    this.#detected.set(agent, { at: this.#now(), detection });
    detection.catch(() => this.#detected.delete(agent));
    return detection;
  }

  async state(): Promise<MarketConnectionsState> {
    // A retired agent (Gemini CLI) is listed only while it is connected, so it can still be disconnected.
    const listed = CONNECT_AGENT_IDS.filter(id => !isRetiredAgent(id) || this.isConnected(id) || this.#legacy.has(id));
    const agents = await Promise.all(listed.map(async id => {
      const detection = await this.#detect(id);
      const undo = this.#stored.undo?.[id];
      return {
        id, label: CONNECT_AGENTS[id].label, installed: detection.installed, version: detection.version,
        cannotConnect: detection.installed ? cannotConnect(CONNECT_AGENTS[id], detection.version) : null,
        connected: this.isConnected(id), lastUsedAt: this.lastUsedAt(id),
        connectSentence: connectSentence(id), disconnectSentence: disconnectSentence(id),
        note: CONNECT_AGENTS[id].note ?? null,
        undoSentence: undo === undefined || this.isConnected(id) || !undo.installation || !undo.publicKey
          ? null : `Puts ${CONNECT_AGENTS[id].label}'s settings file back as it was and opens its access again.`,
        reconnectReason: this.reconnectReason(id),
      };
    }));
    return { enabled: true, agents };
  }

  /** One change at a time: two clicks never run two `mcp add`s. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#busy.then(work, work);
    this.#busy = next.catch(() => {});
    return next;
  }

  #withAgents(agents: Partial<Record<ConnectAgentId, StoredAgent>>, undo = this.#stored.undo): void {
    this.#stored = { version: 1, agents, ...(undo !== undefined && Object.keys(undo).length > 0 ? { undo } : {}) };
  }

  #withoutUndo(agent: ConnectAgentId): Partial<Record<ConnectAgentId, StoredUndo>> | undefined {
    if (this.#stored.undo?.[agent] === undefined) return this.#stored.undo;
    const { [agent]: _gone, ...rest } = this.#stored.undo;
    return rest;
  }

  connect(agent: unknown, choice?: import("./pairedConfig.js").PairInput): Promise<MarketConnectResult> {
    return this.#serial(async () => {
      if (!isConnectAgentId(agent)) return { ok: false, message: "Pick one of your agents." };
      const spec = CONNECT_AGENTS[agent];
      const detection = await this.#detect(agent, true);
      if (!detection.installed || detection.path === null) return { ok: false, message: `${spec.label} is not installed on this computer.` };
      const cannot = cannotConnect(spec, detection.version);
      if (cannot !== null) return { ok: false, message: cannot };
      if (!this.isConnected(agent) && this.reconnectReason(agent) !== null) await this.#removeStaleEntry(agent, detection.path);
      if (!this.isConnected(agent) && this.#deps.pair && this.#deps.revokePaired) {
        const pair = await this.#deps.pair(choice ?? {label:spec.label,project:spec.label+" workspace",access:"read"});
        let saved = false;
        try {
          const result = await (this.#deps.run ?? runCliCommand)(connectCommand(agent,detection.path,pair.config),cliCommandEnv(this.#deps.baseEnv()));
          if (!result.ok || (spec.mcp.kind === "cli" && spec.mcp.addedWhen && !spec.mcp.addedWhen.test(result.output))) {
            return {ok:false,message:"The client did not install its Market connection."};
          }
          this.#withAgents({...this.#stored.agents,[agent]:{installation:pair.id,publicKey:"broker",brokerNetwork:pair.network,connectedAt:this.#now(),lastUsedAt:null}},this.#withoutUndo(agent));
          this.#legacy.delete(agent);
          this.#write();
          saved = true;
          this.#deps.onChange?.();
          return {ok:true,state:await this.state()};
        } finally { if (!saved) await this.#deps.revokePaired(pair.id,pair.network); }
      }
      if (!this.isConnected(agent)) {
        const installation = randomUUID();
        const key = generateKeyPairSync("ed25519");
        const publicKey = key.publicKey.export({ format: "der", type: "spki" }).toString("base64");
        const directory = join(this.#deps.userDataPath, "market-installations");
        ensurePrivateDir(directory);
        const credential = join(directory, installation + ".json");
        writePrivate(credential, JSON.stringify({ installation, key: key.privateKey.export({ type: "pkcs8", format: "pem" }) }));
        const base = externalBridgeCommand(this.#deps.bridge(), agent, this.#deps.userDataPath);
        const bridge = { ...base, args: [...base.args, "--credential", credential] };
        const run = this.#deps.run ?? runCliCommand;
        const result = await run(connectCommand(agent, detection.path, bridge), cliCommandEnv(this.#deps.baseEnv()));
        const added = result.ok && (spec.mcp.kind !== "cli" || spec.mcp.addedWhen === undefined || spec.mcp.addedWhen.test(result.output));
        if (!added) { rmSync(credential, { force: true }); return { ok: false, message: commandFailure(spec.label, result.output) }; }
        // A new Connect replaces what an undo would have put back.
        this.#withAgents({ ...this.#stored.agents, [agent]: { installation, publicKey, connectedAt: this.#now(), lastUsedAt: null } }, this.#withoutUndo(agent));
        this.#legacy.delete(agent);
        this.#write();
      }
      // The agent's own line in Market, with budget 0. Market may not be set up yet: then it appears on first use.
      try { await this.#deps.agentConnection(agent)(); } catch (error) {
        this.#deps.log?.(`market-connect: ${spec.label}'s Market agent will be made on first use (${error instanceof Error ? error.message : "not ready"})`);
      }
      this.#deps.onChange?.();
      return { ok: true, state: await this.state() };
    });
  }

  disconnect(agent: unknown): Promise<MarketConnectResult> {
    return this.#serial(async () => {
      if (!isConnectAgentId(agent)) return { ok: false, message: "Pick one of your agents." };
      const spec = CONNECT_AGENTS[agent];
      // Its access ends first, whatever its app says next.
      this.#revokeAll(agent);
      this.#generations.delete(agent);
      const before = this.#stored.agents[agent];
      if (before?.brokerNetwork) {
        if (!this.#deps.revokePaired) throw new Error("Open the original wallet to disconnect this client.");
        await this.#deps.revokePaired(before.installation,before.brokerNetwork);
      }
      const { [agent]: _gone, ...rest } = this.#stored.agents;
      this.#withAgents(rest);
      const wasLegacy = this.#legacy.delete(agent);
      if (before !== undefined || wasLegacy) this.#write();
      let message: string | null = null;
      if (spec.mcp.kind === "cli" && spec.mcp.remove.kind === "file") {
        // No remove command of its own: Desktop takes out only its entry, keeping a copy (the person clicked Disconnect).
        try {
          const change = this.#removeFromFile(spec.mcp.remove);
          if (change !== null && !before?.brokerNetwork) {
            this.#withAgents(this.#stored.agents, { ...this.#stored.undo, [agent]: { ...change, installation: before?.installation, publicKey: before?.publicKey, connectedAt: before?.connectedAt ?? this.#now() } });
            this.#write();
          }
        } catch (error) {
          message = `${error instanceof Error ? error.message : "Could not change its settings file."} Its access to Market is closed anyway.`;
        }
      } else {
        const detection = await this.#detect(agent, true);
        const command = detection.path === null ? null : disconnectCommand(agent, detection.path);
        if (detection.installed && command !== null) {
          const run = this.#deps.run ?? runCliCommand;
          const result = await run(command, cliCommandEnv(this.#deps.baseEnv()));
          // Already gone from its config (removed by hand) is fine: the access is closed either way.
          const gone = spec.mcp.kind === "cli" && spec.mcp.alreadyGone.test(result.output);
          if (!result.ok && !gone) message = `${commandFailure(spec.label, result.output)} Its access to Market is closed anyway.`;
        }
      }
      this.#deps.onChange?.();
      return message === null ? { ok: true, state: await this.state() } : { ok: false, message };
    });
  }

  #removeFromFile(removal: Extract<McpRemoval, { kind: "file" }>): FileChange | null {
    const env = cliCommandEnv(this.#deps.baseEnv());
    for (const file of removal.files(env)) {
      for (const path of removal.paths) {
        const change = removeEntryFromJsonFile(file, path);
        if (change !== null) return change;
      }
    }
    return null;
  }

  /**
   * Take out the entry an earlier AgenC Desktop added, which starts the bridge
   * with no key, so Connect adds the new one in its place. Nothing is kept to
   * put back: the old entry cannot reach Market any more.
   */
  async #removeStaleEntry(agent: ConnectAgentId, path: string): Promise<void> {
    const spec = CONNECT_AGENTS[agent];
    try {
      if (spec.mcp.kind === "cli" && spec.mcp.remove.kind === "file") {
        this.#removeFromFile(spec.mcp.remove);
      } else {
        const command = disconnectCommand(agent, path);
        if (command !== null) await (this.#deps.run ?? runCliCommand)(command, cliCommandEnv(this.#deps.baseEnv()));
      }
    } catch (error) {
      this.#deps.log?.(`market-connect: could not take out ${spec.label}'s earlier entry (${error instanceof Error ? error.message : "unknown"})`);
    }
  }

  /** Put back the settings file Desktop changed on Disconnect, and the agent's access with it. */
  undo(agent: unknown): Promise<MarketConnectResult> {
    return this.#serial(async () => {
      if (!isConnectAgentId(agent)) return { ok: false, message: "Pick one of your agents." };
      const change = this.#stored.undo?.[agent];
      if (change !== undefined && (!change.installation || !change.publicKey) && !this.isConnected(agent)) return { ok: false, message: RECONNECT_REASON };
      if (!change?.installation || !change.publicKey || this.isConnected(agent)) return { ok: false, message: "There is nothing to put back." };
      const result = undoFileChange(change);
      if (!result.ok) {
        this.#withAgents(this.#stored.agents, this.#withoutUndo(agent));
        this.#write();
        this.#deps.onChange?.();
        return { ok: false, message: `${result.message} Use Connect again instead.` };
      }
      this.#withAgents({ ...this.#stored.agents, [agent]: { installation: change.installation, publicKey: change.publicKey, connectedAt: change.connectedAt, lastUsedAt: null } }, this.#withoutUndo(agent));
      this.#write();
      this.#deps.onChange?.();
      return { ok: true, state: await this.state() };
    });
  }

  /**
   * A bridge asks for its agent's access. Only a connected agent gets one: a
   * market-only binding as its own wallet agent. Returns the bearer, which the
   * caller hands back to that bridge only.
   */
  readonly #paired = new Map<string,MarketOnlyBindingHandle>();
  async attach(ticket: string) {
    try {
      if (!this.#deps.attachPaired) throw new Error();
      const market = await this.#deps.attachPaired(ticket);
      const handle = this.#deps.marketOnlyBinding({label:"paired Market client",market});
      this.#paired.set(handle.token,handle);
      if (this.#paired.size > 128) this.release(this.#paired.keys().next().value!);
      return {ok:true as const,token:handle.token};
    } catch { return {ok:false as const,message:"Pair this client again in Market."}; }
  }
  challenge(): string {
    for (const [nonce, expires] of this.#challenges) if (expires <= this.#now()) this.#challenges.delete(nonce);
    if (this.#challenges.size >= 256) throw new Error("Too many pending connections.");
    const nonce = randomBytes(32).toString("base64url");
    this.#challenges.set(nonce, this.#now() + 15_000);
    return nonce;
  }

  authenticate(body: Record<string, unknown>) {
    const { agent, nonce, signature } = body;
    const refused = { ok: false as const, message: NOT_CONNECTED_MESSAGE };
    if (!isConnectAgentId(agent) || typeof nonce !== "string" || typeof signature !== "string") return refused;
    const before = this.#challenges.get(nonce);
    this.#challenges.delete(nonce);
    const entry = this.#stored.agents[agent];
    if (!entry && this.#legacy.has(agent)) return { ok: false as const, message: RECONNECT_MESSAGE };
    if (!before || before <= this.#now() || !entry) return refused;
    const message = Buffer.from(JSON.stringify(["agenc.market.desktop.v1", entry.installation, agent, nonce]));
    const key = createPublicKey({ key: Buffer.from(entry.publicKey,"base64"), format: "der", type: "spki" });
    return verify(null, message, key, Buffer.from(signature,"base64")) ? this.issue(agent) : refused;
  }

  issue(agent: unknown): { ok: true; token: string } | { ok: false; message: string } {
    if (isConnectAgentId(agent) && !this.isConnected(agent) && this.reconnectReason(agent) !== null) return { ok: false, message: RECONNECT_MESSAGE };
    if (!isConnectAgentId(agent) || !this.isConnected(agent)) return { ok: false, message: NOT_CONNECTED_MESSAGE };
    const entry = this.#stored.agents[agent]!;
    if (entry.brokerNetwork) return {ok:false,message:"Authenticate with this installation’s pairing credential."};
    const generation = this.#generations.get(agent) ?? Symbol();
    this.#generations.set(agent, generation);
    const connection = this.#deps.agentConnection(agent, "app");
    const handle = this.#deps.marketOnlyBinding({
      label: `${agent}-connected`,
      market: {
        installation: { id: entry.installation, project: "shared", journal: join(this.#dir, "..", "market-purchase-intents") },
        standingConnection: () => this.#generations.get(agent) === generation && this.isConnected(agent),
        publicToolUsed: () => this.#touch(agent),
        agentConnection: async () => {
          this.#touch(agent);
          return connection();
        },
      },
    });
    const live = this.#live.get(agent) ?? [];
    live.push(handle);
    while (live.length > MAX_LIVE_PER_AGENT) live.shift()?.revoke();
    this.#live.set(agent, live);
    return { ok: true, token: handle.token };
  }

  /** A bridge is done: its bearer stops working. */
  release(token: string): void {
    this.#paired.get(token)?.revoke();
    this.#paired.delete(token);
    for (const [agent, live] of this.#live) {
      const index = live.findIndex(handle => handle.token === token);
      if (index === -1) continue;
      live[index]!.revoke();
      live.splice(index, 1);
      if (live.length === 0) this.#live.delete(agent);
      return;
    }
  }

  liveCount(agent: ConnectAgentId): number { return this.#live.get(agent)?.length ?? 0; }

  walletReplaced(network: string) {
    for (const token of this.#paired.keys()) this.release(token);
    for (const id of this.#live.keys()) this.#revokeAll(id);
    this.#generations.clear();
    const agents={...this.#stored.agents};
    for (const id of CONNECT_AGENT_IDS) {
      if (agents[id] && (!agents[id]!.brokerNetwork || agents[id]!.brokerNetwork===network)) delete agents[id];
    }
    this.#withAgents(agents,{});
    this.#write();
    this.#deps.onChange?.();
  }
  #revokeAll(agent: ConnectAgentId): void {
    for (const handle of this.#live.get(agent) ?? []) handle.revoke();
    this.#live.delete(agent);
  }

  dispose(): void {
    for (const token of this.#paired.keys()) this.release(token);
    this.#generations.clear();
    for (const agent of [...this.#live.keys()]) this.#revokeAll(agent);
    this.unpublishSocket();
  }

  #touch(agent: ConnectAgentId): void {
    const entry = this.#stored.agents[agent];
    if (entry === undefined) return;
    const now = this.#now();
    this.#withAgents({ ...this.#stored.agents, [agent]: { ...entry, lastUsedAt: now } });
    const last = this.#lastWritten.get(agent) ?? 0;
    if (now - last >= LAST_USED_WRITE_MS) {
      this.#lastWritten.set(agent, now);
      try { this.#write(); } catch { /* shown from memory until the next write */ }
    }
    this.#deps.onChange?.();
  }
}
