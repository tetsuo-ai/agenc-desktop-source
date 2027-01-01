import { chatWallet } from "./chatWallet.js";
import { listenWindowsPipe } from "../vendor/agenc-wallet/windows-pipe.js";
/**
 * Exposes the app's own surfaces to the agent as one MCP server: the
 * browser pane, and the terminal pane's shell.
 *
 * The agent runs in Core; native surfaces live here. Production uses private
 * sessionConfig bindings attached by DaemonBridge, never global registration.
 * The no-control constructor preserves the old browser-only embedding API;
 * Desktop always supplies DesktopControl and must not fall back to that mode.
 *
 * Security: private production mode uses an owner-only Unix socket, a bearer
 * minted per owner binding, and Host/Origin checks. The separate loopback
 * listener for Messages cannot resolve private socket bindings.
 */

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdtemp, realpath, rmdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { type AddressInfo, type Socket } from "node:net";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import type { BrowserPane, PageSnapshot } from "./browserPane.js";
import type { TerminalHost, DesktopSurfaceOwner } from "./terminal.js";
import type { DesktopControl } from "./desktopControl.js";
import type { SessionMcpServerConfig } from "../vendor/agenc-sdk/protocol.js";
import { registerMessageTools, type MessageCaller, type MessageToolHost } from "./messages/agentTools.js";
import { MESSAGE_SERVER } from "./messageToolNames.js";
import { createDesktopToolServer, createMessageToolServer } from "./desktopTools.js";
import type { MarketChats } from "./market/marketChat.js";
import { agentSellerNames } from "./market/marketContacts.js";
import { marketInstructions, registerMarketTools, type MarketToolHost } from "./market/marketTools.js";
import type { DelegationToolHost } from "./delegation/delegateTools.js";
import { installDesktopSchemaBoundary, MAX_TOOL_INPUT_ELEMENTS } from "./desktopSchemaBoundary.js";
import { WalletClientError } from "../vendor/agenc-wallet/socket-client.js";

const SERVER_NAME = "agenc-desktop";
/** What this server was called before it grew the terminal tools. */
const LEGACY_SERVER_NAMES = ["agenc-browser"];
/** Browser tools mutate only the app-owned pane, never an argument-selected file. */
const VIRTUAL_NO_FS_WRITE_TOOLS = [
  "browser_navigate",
  "browser_snapshot",
  "browser_read_text",
  "browser_click",
  "browser_type",
  "browser_press_key",
  "browser_scroll",
  "browser_back",
  "browser_forward",
  "browser_screenshot",
  "browser_evaluate",
  "browser_wait_for",
  "browser_downloads",
  "browser_console",
] as const;
/** Stable loopback port; any free port is used when this one is taken. */
const PREFERRED_PORT = 43117;
const MCP_TRANSPORT_CLOSE_MS = 500;
const MCP_HTTP_CLOSE_MS = 750;
const MAX_MCP_BODY_BYTES = 1_048_576;
const MAX_AUTHORITY_BODY_BYTES = 4096;
type AuthorityProofProvider = (config: SessionMcpServerConfig, nonce: string) =>
  { signature: string } | Promise<{ signature: string }>;
const authorityChallengeSchema = z.object({
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  authorizationHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/** A broken transport must not keep the desktop's explicit shutdown pending. */
async function settleBefore(pending: Promise<unknown>, milliseconds: number): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      pending.catch(() => {}),
      new Promise<void>((resolve) => { deadline = setTimeout(resolve, milliseconds); }),
    ]);
  } finally { clearTimeout(deadline); }
}

function renderSnapshot(snapshot: PageSnapshot): string {
  const lines = snapshot.elements.map((entry) => {
    const value = entry.value !== undefined ? ` = ${JSON.stringify(entry.value)}` : "";
    return `${entry.ref}  ${entry.role}  ${JSON.stringify(entry.name)}${value}`;
  });
  return [
    `url: ${snapshot.url}`,
    `title: ${snapshot.title}`,
    `interactive elements (${snapshot.elements.length}):`,
    ...lines,
  ].join("\n");
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

/** A Desktop chat session's binding: every Desktop tool, for one owner. */
interface OwnerBinding { readonly token: string; readonly owner: DesktopSurfaceOwner }
/**
 * An outside agent's binding (a person's own CLI in a terminal tab): the seven
 * market tools through one wallet agent. In-app chat bindings can also
 * request a reviewed Messages exchange for that chat only. It is never in
 * `#owners`, so it can never reach a browser, terminal, window, settings or
 * routine tool, and no sessionConfig or authority proof is ever made from it.
 */
/** `id` names the binding in what Market keeps of its calls; never the bearer, which stays in memory. */
interface MarketOnlyBinding { readonly token: string; readonly id: string; readonly marketOnly: { readonly label: string; readonly market: MarketToolHost };
  /** The Desktop chat whose transcript draws this binding's cards. Never part of a call's identity: that is `id`, new per launch. */
  readonly chatSession?: string;
  readonly canShare?: () => boolean;
  readonly messagesOnly?: { stop: () => void };
  readonly limitClaude?: MessageCaller["limitClaude"];
  readonly notice?: MessageCaller["notice"];
  /** Windows Core uses only Market. Keep its existing binding id for money cards. */
  readonly nativeChat?: string }
/**
 * Claude Code's permission prompt tool for a chat whose agent it is: one tool,
 * `permission_prompt`, which shows the ask to the person and returns their
 * answer. Separate from the chat tool binding.
 */
interface PermissionBinding { readonly token: string; readonly permission: { readonly label: string; readonly ask: PermissionPromptHandler } }
interface MessageBinding {
  readonly token: string;
  readonly messages: DesktopSurfaceOwner;
  readonly active: (dispatch: boolean) => boolean;
  pending: number;
}
type OutsideBinding = MarketOnlyBinding | PermissionBinding;
type Binding = OwnerBinding | OutsideBinding | MessageBinding;

/** Answers one permission ask: Claude Code's own result shape, as an object. */
export type PermissionPromptHandler = (request: { tool_name: string; input: unknown; tool_use_id?: string }) =>
  Promise<{ behavior: "allow"; updatedInput: unknown } | { behavior: "deny"; message: string }>;

/** The name the permission tool is served under, and the server name it is registered with in Claude Code. */
export const PERMISSION_PROMPT_TOOL = "permission_prompt";

/** Answers a connected agent's bridge: a bearer for its market-only binding, or a refusal in words. */
export interface MarketConnectHandler {
  attach?(ticket: string): Promise<{ok:true;token:string}|{ok:false;message:string}>;
  challenge(): string;
  authenticate(body: Record<string, unknown>): { ok: true; token: string } | { ok: false; message: string };
  release(token: string): void;
}

/** The route a connected agent's bridge asks on. */
export const MARKET_CONNECT_PATH = "/market/connect";

/** What the launcher needs to hand an outside agent's bridge. Never logged. */
export interface MarketOnlyBindingHandle {
  /** The private Unix socket the bridge connects to. */
  readonly socketPath: string;
  /** The logical HTTP endpoint (Host header) behind that socket. */
  readonly endpoint: string;
  /** This binding's own bearer. Reaches the bridge only through its environment. */
  readonly token: string;
  /** Drop the bearer and close its open MCP transports. Idempotent. */
  revoke(): void;
}

export class BrowserMcpServer {
  #http: Server | null = null;
  #messageHttp?: Server;
  #messagePort?: Promise<number>;
  readonly #messageBindings = new Map<string, MessageBinding>();
  #token = "";
  #port = 0;
  #registrationRun: Promise<void> | null = null;
  #startRun: Promise<string> | null = null;
  #stopRun: Promise<void> | null = null;
  #generation = 0;
  #stopping = false;
  readonly #connections = new Set<Socket>();
  readonly #owners = new Map<string, OwnerBinding>();
  /** Outside agents' market-only bindings, keyed by bearer. Empty unless the feature is on. */
  readonly #marketOnly = new Map<string, OutsideBinding>();
  readonly #transportTokens = new Map<string, string>();
  #closeWindowsPipe?: () => void;
  #authorityProof: AuthorityProofProvider | null = null;
  #socket: { path: string; directory: string; directoryDev: number; directoryIno: number; dev?: number; ino?: number } | null = null;

  constructor(
    private readonly pane: BrowserPane,
    private readonly terminal: TerminalHost,
    private readonly runCli: (args: readonly string[]) => Promise<string>,
    private readonly control?: DesktopControl,
  ) {}

  /** Main-only endpoint identity proof. Never exposed through MCP tool arguments. */
  setAuthorityProof(provider: AuthorityProofProvider): void { this.#authorityProof = provider; }

  #marketChats?: MarketChats;
  setMarketChats(chats: MarketChats): void { this.#marketChats = chats; }
  #market: MarketToolHost | undefined;
  #marketConnect: MarketConnectHandler | null = null;
  /**
   * "Connect your agent": a bridge started by the person's own Claude Code or
   * Codex asks here, over the private socket, for its agent's market-only
   * binding. Null (the default) leaves the route answering 404.
   */
  setMarketConnect(handler: MarketConnectHandler | null): void { this.#marketConnect = handler; }
  #socketListener: ((path: string | null) => void) | null = null;
  /** Told the private socket's path once it serves, and null when it stops. */
  onSocket(listener: ((path: string | null) => void) | null): void { this.#socketListener = listener; }
  /** Give new session tool servers the market tools (find, hire, status, review). */
  setMarketHost(market: MarketToolHost): void { this.#market = market; }
  #messages: MessageToolHost | undefined;
  setMessageHost(messages: MessageToolHost | undefined): void { this.#messages = messages; }
  #delegation: DelegationToolHost | undefined;
  /** Give new session tool servers the delegation tools too (AGENC_DESKTOP_TIMELINE=1 only). */
  setDelegationHost(delegation: DelegationToolHost): void { this.#delegation = delegation; }

  /** Trusted main-process binding; never accept caller identity from tool arguments. */
  sessionConfig(owner: DesktopSurfaceOwner): SessionMcpServerConfig {
    if (!this.control || !this.url) throw new Error("Desktop controls are not running.");
    if (typeof owner.sessionId !== "string" || owner.sessionId.length === 0 || owner.sessionId.length > 256 ||
      !Number.isSafeInteger(owner.windowId) || owner.windowId <= 0 || !isAbsolute(owner.cwd)) throw new Error("Invalid Desktop session binding.");
    const marked = !owner.routineRun && chatWallet.state(owner.sessionId) === "messages";
    const key = JSON.stringify([owner.sessionId, owner.windowId, owner.cwd, owner.routineRun, marked]);
    let entry = this.#owners.get(key);
    if (!entry) {
      // A resumed Messages runtime must not share a bearer or an open
      // transport with its predecessor, even in the same window and cwd.
      if (marked) this.#revokeOwners(prior => prior.sessionId === owner.sessionId && !prior.routineRun);
      entry = { token: randomBytes(24).toString("hex"), owner: { ...owner } };
      this.#owners.set(key, entry);
    }
    return { name: "agenc-desktop-control", transport: "http", endpoint: this.url,
      headers: { Authorization: `Bearer ${entry.token}` }, localOnly: true, required: true };
  }

  // An unsigned localOnly attachment uses loopback HTTP. Only Core's
  // signed control attachment can use the private Unix socket.
  async messageConfig(owner: DesktopSurfaceOwner, active: MessageBinding["active"]): Promise<SessionMcpServerConfig> {
    if (!this.control || this.#stopping || !this.#messages || !this.#market || owner.routineRun || !active(false))
      throw new Error("Messages are unavailable.");
    // On reconnect Core can refresh the old overlay before we replace
    // this bearer. An expired Messages server must not block ordinary tools.
    const required = chatWallet.state(owner.sessionId) === "messages";
    if (!required && this.#messages.enabled?.() === false) throw new Error("Messages are unavailable.");
    if (required)
      this.#revokeOwners(prior => prior.sessionId === owner.sessionId && !prior.routineRun);
    else this.revokeMessages(owner.sessionId);
    const token = randomBytes(32).toString("hex");
    const binding = { token, messages: { ...owner }, active, pending: 0 };
    this.#messageBindings.set(token, binding);
    try {
      const port = await (this.#messagePort ??= this.#listenForMessages());
      if (this.#stopping || !this.#live(binding)) throw new Error("Messages are unavailable.");
      return { name: MESSAGE_SERVER, transport: "http", endpoint: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${token}` }, localOnly: true, required };
    } catch (error) {
      this.#messageBindings.delete(token);
      throw error;
    }
  }

  #listenForMessages(): Promise<number> {
    const http = createServer((request, response) => {
      if (this.#stopping || http !== this.#messageHttp) { response.writeHead(503).end(); return; }
      if (request.url !== "/mcp") { response.writeHead(404).end(); return; }
      const authorization = request.headers.authorization;
      const binding = authorization?.startsWith("Bearer ") ? this.#messageBindings.get(authorization.slice(7)) : undefined;
      if (!binding || !this.#live(binding)) { response.writeHead(401).end("Messages binding is inactive or missing."); return; }
      const port = (http.address() as AddressInfo).port;
      if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) {
        response.writeHead(403).end(); return;
      }
      // Revoke immediately for new work. Let a submitted call finish
      // writing its result before closing its MCP transport.
      if (request.method === "POST") {
        binding.pending++;
        response.once("close", () => {
          if (--binding.pending === 0 && !this.#messageBindings.has(binding.token))
            this.#revokeTokens(new Set([binding.token]));
        });
      }
      void this.#handle(request, response, this.#generation, binding, port).catch(error => {
        if (!response.headersSent) response.writeHead(error instanceof RangeError ? 413 : 500).end();
      });
    });
    this.#messageHttp = http;
    this.#trackConnections(http);
    return new Promise<number>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => {
        http.removeListener("error", reject);
        resolve((http.address() as AddressInfo).port);
      });
    }).catch(error => {
      if (http === this.#messageHttp) { this.#messageHttp = undefined; this.#messagePort = undefined; }
      throw error;
    });
  }

  revokeMessages(sessionId?: string): void {
    for (const binding of this.#messageBindings.values()) {
      if (sessionId === undefined || sessionId === binding.messages.sessionId) this.#revokeMessage(binding);
    }
  }

  #revokeMessage(binding: MessageBinding): void {
    this.#messageBindings.delete(binding.token);
    if (!binding.pending) this.#revokeTokens(new Set([binding.token]));
  }

  get ownerCount(): number { return this.#owners.size; }

  get marketOnlyCount(): number { return this.#marketOnly.size; }

  /**
   * An outside agent can access Market and, only from an interactive
   * Desktop chat, request a Messages review. Its Market tools act
   * through `market` (one wallet agent), with a bearer of its own. The
   * caller revokes it when the agent's terminal closes; stop() drops all.
   */
  marketOnlyBinding(options: { label: string; market: MarketToolHost; nativeSession?: string; nativeChat?: string;
    /** The Desktop chat this agent runs for: the Market cards its calls raise are drawn in that chat (chatCards.ts). */
    chatSession?: string; canShare?: () => boolean; messagesOnly?: { stop: () => void };
    limitClaude?: MessageCaller["limitClaude"]; notice?: MessageCaller["notice"] }): MarketOnlyBindingHandle {
    if (!this.control || !this.url || this.#socket === null) throw new Error("Desktop controls are not running.");
    if (typeof options.label !== "string" || options.label.length === 0 || options.label.length > 64) throw new Error("Invalid outside agent binding.");
    // A call's identity is per launch (`id`): a relaunched, resumed or moved chat whose model numbers its calls again
    // ("call_0") must not get an earlier launch's settled answer. The chat id only routes its cards (money review item 15).
    const binding: MarketOnlyBinding = { token: randomBytes(32).toString("hex"), id: options.nativeSession ?? `outside-${randomBytes(8).toString("hex")}`, marketOnly: { label: options.label, market: options.market },
      chatSession: options.chatSession, nativeChat: options.nativeChat, canShare: options.canShare,
      messagesOnly: options.messagesOnly, limitClaude: options.limitClaude, notice: options.notice };
    this.#marketOnly.set(binding.token, binding);
    const token = binding.token;
    return { socketPath: this.#socket.path, endpoint: this.url, token, revoke: () => this.#revokeTokens(new Set([token])) };
  }

  /**
   * A binding for Claude Code's permission prompt tool in one outside chat:
   * one tool, answered by `ask`. Revoked with the chat's process.
   */
  permissionBinding(options: { label: string; ask: PermissionPromptHandler }): MarketOnlyBindingHandle {
    if (!this.control || !this.url || this.#socket === null) throw new Error("Desktop controls are not running.");
    if (typeof options.label !== "string" || options.label.length === 0 || options.label.length > 64) throw new Error("Invalid outside agent binding.");
    const binding: PermissionBinding = { token: randomBytes(32).toString("hex"), permission: { label: options.label, ask: options.ask } };
    this.#marketOnly.set(binding.token, binding);
    const token = binding.token;
    return { socketPath: this.#socket.path, endpoint: this.url, token, revoke: () => this.#revokeTokens(new Set([token])) };
  }

  /** Every outside agent's binding, at once (the app is quitting). */
  revokeMarketOnly(): void { this.#revokeTokens(new Set(this.#marketOnly.keys())); }

  #live(binding: Binding | undefined): boolean {
    if (binding === undefined) return false;
    if ("messages" in binding) return this.#messageBindings.get(binding.token) === binding && binding.active(false);
    return "owner" in binding ? [...this.#owners.values()].includes(binding) : this.#marketOnly.get(binding.token) === binding;
  }

  /** A verified ended or pruned scheduled run loses its bearer and transports. */
  revokeRoutineRun(routineId: string, runId: string, sessionId: string): void {
    this.#revokeOwners(owner => owner.sessionId === sessionId &&
      owner.routineRun?.routineId === routineId && owner.routineRun.runId === runId);
  }

  revokeWindow(windowId: number): void {
    this.#revokeOwners(owner => owner.windowId === windowId);
  }

  #revokeOwners(matches: (owner: DesktopSurfaceOwner) => boolean): void {
    const revoked = new Set<string>();
    for (const [key, entry] of this.#owners) if (matches(entry.owner)) { revoked.add(entry.token); this.#owners.delete(key); }
    for (const entry of this.#messageBindings.values()) if (matches(entry.messages)) this.#revokeMessage(entry);
    this.#revokeTokens(revoked);
  }

  #revokeTokens(revoked: ReadonlySet<string>): void {
    for (const token of revoked) this.#marketOnly.delete(token);
    for (const [id, token] of this.#transportTokens) if (revoked.has(token)) {
      const transport = this.#sessions.get(id); this.#transportTokens.delete(id); this.#sessions.delete(id);
      void transport?.close().catch(() => {});
    }
  }

  get url(): string | null {
    return this.#port === 0 ? null : `http://127.0.0.1:${this.#port}/mcp`;
  }

  /** Native bootstrap only. The signed authority record, not tool arguments, publishes this path. */
  get socketPath(): string | null { return this.control && this.url ? this.#socket?.path ?? null : null; }

  #buildServer(binding?: Binding): McpServer {
    if (this.control) {
      if (!binding) throw new Error("Missing private Desktop session binding.");
      if ("messages" in binding) {
        if (!this.#market || !this.#messages) throw new Error("Messages are unavailable.");
        return createMessageToolServer(binding.messages, () => this.#live(binding) && binding.active(true), this.#market, this.#messages);
      }
      if ("marketOnly" in binding) return this.#buildMarketOnlyServer(binding);
      if ("permission" in binding) return this.#buildPermissionServer(binding);
      return createDesktopToolServer(this.pane, this.terminal, this.control, binding.owner,
        () => [...this.#owners.values()].includes(binding), this.#market, this.#delegation, this.#messages, this.#marketChats);
    }
    const server = new McpServer(
      { name: SERVER_NAME, version: "1.0.0" },
      {
        maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS,
        instructions:
          "Two surfaces of AgenC Desktop that the user is watching on screen: " +
          "the browser pane and the terminal pane.\n\n" +
          "TERMINAL. terminal_run types a command into the terminal pane and " +
          "returns its output. That pane is a real shell the user is looking " +
          "at and can type into at the same time, so they watch the command " +
          "appear and run. Whenever the user says terminal, console, shell, " +
          "or asks to see a command run, use terminal_run instead of any " +
          "private shell tool: only this one is visible to them. State stays " +
          "between calls (cd, exports, a running server), terminal_read shows " +
          "recent output including what the user typed, and terminal_type " +
          "sends raw keys such as Ctrl-C.\n\n" +
          "BROWSER. Call browser_navigate first, then browser_snapshot to list " +
          "interactive elements as ref ids, then act on those refs. Prefer " +
          "browser_read_text over screenshots for reading content, " +
          "browser_wait_for after actions that load, and browser_evaluate when " +
          "you need full DOM control. The page runs in an isolated browser " +
          "session with device permissions denied; downloads are saved into " +
          "the workspace.",
      },
    );

    server.registerTool(
      "browser_navigate",
      {
        title: "Open a URL",
        description:
          "Open a URL in the app's browser pane and return a snapshot of the page's interactive elements.",
        inputSchema: { url: z.string().describe("URL to open; https is assumed when the scheme is missing") },
      },
      async ({ url }) => text(renderSnapshot(await this.pane.navigate(url, true))),
    );

    server.registerTool(
      "browser_snapshot",
      {
        title: "Snapshot the page",
        description:
          "List the current page's interactive elements with ref ids (ref_1, ref_2, …) for clicking and typing.",
        inputSchema: {},
      },
      async () => text(renderSnapshot(await this.pane.snapshot())),
    );

    server.registerTool(
      "browser_read_text",
      {
        title: "Read page text",
        description: "Return the visible text of the page (main/article when present).",
        inputSchema: { maxChars: z.number().int().positive().max(40_000).optional() },
      },
      async ({ maxChars }) => text(await this.pane.readText(maxChars ?? 8000)),
    );

    server.registerTool(
      "browser_click",
      {
        title: "Click an element",
        description: "Click an element by its ref id from browser_snapshot (a CSS selector also works).",
        inputSchema: { ref: z.string().describe("ref id such as ref_3, or a CSS selector") },
      },
      async ({ ref }) => {
        const result = await this.pane.click(ref);
        const snapshot = await this.pane.snapshot();
        return text(`${result}\n\n${renderSnapshot(snapshot)}`);
      },
    );

    server.registerTool(
      "browser_type",
      {
        title: "Type text",
        description:
          "Type into a field (focus it first by ref) and optionally press Enter to submit.",
        inputSchema: {
          ref: z.string().optional().describe("field to focus; omit to type into the current focus"),
          text: z.string(),
          submit: z.boolean().optional(),
        },
      },
      async ({ ref, text: value, submit }) => {
        const result = await this.pane.type(ref ?? null, value, submit === true);
        const snapshot = await this.pane.snapshot();
        return text(`${result}\n\n${renderSnapshot(snapshot)}`);
      },
    );

    server.registerTool(
      "browser_press_key",
      {
        title: "Press a key",
        description: "Send a single key to the page (Enter, Escape, Tab, ArrowDown …).",
        inputSchema: { key: z.string() },
      },
      async ({ key }) => text(await this.pane.pressKey(key)),
    );

    server.registerTool(
      "browser_scroll",
      {
        title: "Scroll the page",
        description: "Scroll the page up or down.",
        inputSchema: {
          direction: z.enum(["up", "down"]),
          amount: z.number().int().positive().max(5000).optional(),
        },
      },
      async ({ direction, amount }) => text(await this.pane.scroll(direction, amount ?? 600)),
    );

    server.registerTool(
      "browser_back",
      { title: "Go back", description: "Go back in browser history.", inputSchema: {} },
      async () => {
        await this.pane.goBack(undefined, true);
        return text("went back");
      },
    );

    server.registerTool(
      "browser_forward",
      { title: "Go forward", description: "Go forward in browser history.", inputSchema: {} },
      async () => {
        await this.pane.goForward(undefined, true);
        return text("went forward");
      },
    );

    server.registerTool(
      "browser_screenshot",
      {
        title: "Screenshot the page",
        description: "Capture the visible page as a PNG image. Prefer browser_read_text for text.",
        inputSchema: {},
      },
      async () => ({
        content: [
          { type: "image" as const, data: await this.pane.screenshot(), mimeType: "image/png" },
        ],
      }),
    );

    server.registerTool(
      "browser_evaluate",
      {
        title: "Run JavaScript in the page",
        description:
          "Evaluate JavaScript in the current page and return the result as text. " +
          "Full control for anything refs cannot express: read structured data, " +
          "drive custom widgets, extract many values in one call. Async code and " +
          "`return` statements are supported.",
        inputSchema: {
          expression: z
            .string()
            .describe("JS expression or statements, e.g. [...document.querySelectorAll('h2')].map(h => h.innerText)"),
        },
      },
      async ({ expression }) => text(await this.pane.evaluate(expression)),
    );

    server.registerTool(
      "browser_wait_for",
      {
        title: "Wait for the page",
        description:
          "Wait until text appears, a CSS selector matches, or loading settles. " +
          "Use after actions that trigger navigation or async rendering.",
        inputSchema: {
          text: z.string().optional(),
          selector: z.string().optional(),
          timeoutMs: z.number().int().positive().max(60_000).optional(),
        },
      },
      async (options) => {
        const result = await this.pane.waitFor(options);
        return text(`${result}\n\n${renderSnapshot(await this.pane.snapshot())}`);
      },
    );

    server.registerTool(
      "browser_downloads",
      {
        title: "List downloaded files",
        description:
          "Paths of files the page downloaded during this run, saved under the workspace so file tools can read them.",
        inputSchema: {},
      },
      async () => {
        const files = this.pane.downloads();
        return text(files.length > 0 ? files.join("\n") : "no downloads yet");
      },
    );

    server.registerTool(
      "browser_console",
      {
        title: "Read console output",
        description: "Return console messages logged by the page since the last navigation.",
        inputSchema: {},
      },
      async () => {
        const messages = this.pane.consoleMessages();
        return text(messages.length > 0 ? messages.join("\n") : "no console output");
      },
    );


    // ── The terminal pane: the same shell the user is typing into ──────

    server.registerTool(
      "terminal_run",
      {
        title: "Run a command in the terminal",
        description:
          "Run a command in the terminal the user is watching, and return its output. " +
          "Use this whenever the user mentions the terminal, console or shell, or wants " +
          "to see a command run: a private shell tool does the work invisibly, this one " +
          "does it on screen. It is a real interactive session, so state carries between " +
          "calls and the user can type into it or interrupt it while it runs. One command " +
          "per call; if it has not finished, call terminal_read for the rest. " +
          "Opens a terminal pane if none is showing.",
        inputSchema: {
          command: z.string().describe("the command line to type, without the trailing newline"),
          timeoutSeconds: z
            .number()
            .int()
            .positive()
            .max(600)
            .optional()
            .describe("how long to wait for it to settle; default 30"),
        },
      },
      async ({ command, timeoutSeconds }) =>
        text(await this.terminal.run(command, (timeoutSeconds ?? 30) * 1000)),
    );

    server.registerTool(
      "terminal_read",
      {
        title: "Read the terminal",
        description:
          "Return the recent output of the terminal pane, including anything the user typed themselves.",
        inputSchema: { maxChars: z.number().int().positive().max(40_000).optional() },
      },
      async ({ maxChars }) => text(await this.terminal.read(maxChars ?? 8000)),
    );

    server.registerTool(
      "terminal_type",
      {
        title: "Send keys to the terminal",
        description:
          "Write raw input to the shell without waiting: answers to a prompt, or a control " +
          'character such as "\u0003" for Ctrl-C to stop what is running.',
        inputSchema: {
          data: z.string().describe("exact characters to send; include \\r to submit a line"),
        },
      },
      async ({ data }) => text(await this.terminal.type(data)),
    );

    return server;
  }

  /** Only a native, bound chat can also request a Messages review. */
  #buildMarketOnlyServer(binding: MarketOnlyBinding): McpServer {
    const valid = (): boolean => this.#marketOnly.get(binding.token) === binding;
    if (binding.messagesOnly) {
      if (!this.#messages || !this.#market || !binding.chatSession || binding.marketOnly.label !== "claude-code")
        throw new Error("Messages are unavailable.");
      return createMessageToolServer({ sessionId: binding.chatSession, agent: "claude-code", canShare: binding.canShare, stop: binding.messagesOnly.stop },
        () => valid() && binding.canShare?.() === true, this.#market, this.#messages);
    }
    const server = new McpServer({ name: "agenc-market", version: "1.0.0" }, { instructions: marketInstructions(process.platform), maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS });
    installDesktopSchemaBoundary(server, valid, undefined, this.#messages);
    if (this.#messages && binding.chatSession) {
      registerMessageTools(server, this.#messages, {
        sessionId: binding.chatSession, agent: binding.marketOnly.label, valid, canShare: binding.canShare,
        limitClaude: binding.limitClaude, notice: binding.notice,
      });
    }
    // Its services, and the record of its hires and requests, are kept by the app's Market for the agent its own connection acts for.
    const market = this.#market;
    registerMarketTools(server, {
      agentConnection: async () => {
        if (!valid()) throw new WalletClientError("NOT_AVAILABLE", "This agent's connection to Market was closed.");
        return binding.marketOnly.market.agentConnection(null);
      },
      publicSearch: market?.publicSearch?.bind(market),
      publicContacts: market?.publicContacts?.bind(market),
      workerSetup: market?.workerSetup,
      portableOffers: market?.portableOffers,
      verifyPairedService:market?.verifyPairedService?.bind(market),
      pairedServicePin:market?.pairedServicePin?.bind(market),
      continuity: market?.continuity?.bind(market),
      ...(market?.offers !== undefined ? { offers: market.offers } : {}),
      ...(market?.calls !== undefined ? { calls: market.calls } : {}),
      ...(market?.callScope !== undefined ? { callScope: () => market.callScope!() } : {}),
      publicToolUsed: () => binding.marketOnly.market.publicToolUsed?.(),
      ...(market?.displaySolUsd !== undefined ? { displaySolUsd: signal => market.displaySolUsd!(signal) } : {}),
      supportsChosenWork: () => market?.supportsChosenWork?.() === true,
      supportsOwnDelivery: () => market?.supportsOwnDelivery?.() === true,
      ...(market?.takeRefusal !== undefined ? { takeRefusal: (agentId: string, said: string, asked: number, code?: string) => market.takeRefusal!(agentId, said, asked, code) } : {}),
      ...(market?.oneJobPerKey !== undefined ? { oneJobPerKey: () => market.oneJobPerKey!() } : {}),
    }, null, {
      platform: process.platform, access: binding.marketOnly.market.access, bindingValid: valid, sessionId: binding.id,
      marketChats: this.#marketChats, chatSession: binding.chatSession, nativeChat: binding.nativeChat,
      ...(this.#messages && binding.chatSession ? { sellerNames: agentSellerNames(this.#messages) } : {}),
      standingConnection: binding.marketOnly.market.standingConnection, installation: binding.marketOnly.market.installation,
    });
    return server;
  }

  /** The permission prompt tool, nothing else. */
  #buildPermissionServer(binding: PermissionBinding): McpServer {
    const valid = (): boolean => this.#marketOnly.get(binding.token) === binding;
    const server = new McpServer({ name: "agenc-desktop-permissions", version: "1.0.0" }, { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS });
    installDesktopSchemaBoundary(server, valid);
    server.registerTool(PERMISSION_PROMPT_TOOL, {
      description: "AgenC Desktop asks the person whether this tool call may run, and returns their answer.",
      inputSchema: { tool_name: z.string().max(512), input: z.unknown(), tool_use_id: z.string().max(512).optional() },
    }, async (args: { tool_name: string; input?: unknown; tool_use_id?: string }) => {
      const result = valid()
        ? await binding.permission.ask({ tool_name: args.tool_name, input: args.input ?? {}, ...(args.tool_use_id !== undefined ? { tool_use_id: args.tool_use_id } : {}) })
        : { behavior: "deny" as const, message: "AgenC Desktop closed this chat." };
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    });
    return server;
  }

  /** One transport + server per MCP session, keyed by session id. */
  readonly #sessions = new Map<string, StreamableHTTPServerTransport>();
  /** Includes transports still completing initialization, before they have an id. */
  readonly #transports = new Set<StreamableHTTPServerTransport>();

  async start(): Promise<string> {
    if (this.#stopRun !== null) await this.#stopRun;
    if (this.#startRun !== null) return this.#startRun;
    if (this.url !== null) return this.url;
    this.#stopping = false;
    const generation = ++this.#generation;
    const run = this.#startOnce(generation);
    this.#startRun = run;
    try { return await run; } finally { if (this.#startRun === run) this.#startRun = null; }
  }

  #trackConnections(http: Server): void {
    const generation = this.#generation;
    http.on("connection", (socket) => {
      if (this.#stopping || generation !== this.#generation) { socket.destroy(); return; }
      this.#connections.add(socket);
      socket.once("close", () => this.#connections.delete(socket));
    });
  }

  async #startOnce(generation: number): Promise<string> {
    this.#token = randomBytes(24).toString("hex");

    // Bind first: the rebinding guard matches the Host header verbatim,
    // so the allow-list needs the port the OS just handed us.
    const http = createServer((request, response) => {
      if (this.#stopping || generation !== this.#generation) {
        response.writeHead(503, { Connection: "close" }).end("mcp server stopping");
        return;
      }
      // Core proves endpoint identity before sending the bearer credential.
      // This does not authenticate arbitrary callers or expose an owner/token.
      if (request.url?.split("?")[0] === "/mcp/authority") {
        void this.#handleAuthority(request, response, generation).catch(error => {
          if (!response.headersSent) response.writeHead(error instanceof RangeError ? 413 : 500).end("authority proof unavailable");
        });
        return;
      }
      if (request.url?.split("?")[0] === MARKET_CONNECT_PATH) {
        void this.#handleMarketConnect(request, response).catch(() => {
          if (!response.headersSent) response.writeHead(400).end();
        });
        return;
      }
      const authorization = request.headers.authorization ?? "";
      const binding: Binding | undefined = this.control
        ? [...this.#owners.values()].find(entry => authorization === `Bearer ${entry.token}`) ?? this.#marketOnlyFor(authorization)
        : undefined;
      if (this.control ? binding === undefined : authorization !== `Bearer ${this.#token}`) {
        response.writeHead(401).end("unauthorized");
        return;
      }
      void this.#handle(request, response, generation, binding).catch(error => {
        if (!response.headersSent) response.writeHead(error instanceof RangeError ? 413 : 500).end("mcp request rejected");
      });
    });
    this.#trackConnections(http);
    this.#http = http;
    try {
      if (this.control && process.platform === "win32") {
        const endpoint = "\\\\.\\pipe\\agenc-market-" + randomBytes(16).toString("hex");
        this.#closeWindowsPipe = await listenWindowsPipe(endpoint, client => http.emit("connection", client));
        this.#socket = { path: endpoint, directory: "", directoryDev: 0, directoryIno: 0 };
        this.#port = PREFERRED_PORT;
      } else if (this.control) {
        if (typeof process.getuid !== "function") throw new Error("Private Desktop controls require a POSIX Unix socket.");
        // A short private directory avoids macOS's 104-byte sockaddr_un limit,
        // regardless of the length of the operator's AGENC_HOME.
        const directory = await mkdtemp(join(await realpath("/tmp"), "agenc-dc-"));
        const directoryStat = await lstat(directory);
        this.#socket = { directory, path: join(directory, "control.sock"), directoryDev: directoryStat.dev, directoryIno: directoryStat.ino };
        if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || directoryStat.uid !== process.getuid()
          || (directoryStat.mode & 0o7777) !== 0o700 || Buffer.byteLength(this.#socket.path, "utf8") > 103) {
          throw new Error("Unsafe private Desktop socket directory.");
        }
        await new Promise<void>((resolve, reject) => {
          http.once("error", reject); http.listen(this.#socket!.path, () => { http.removeListener("error", reject); resolve(); });
        });
        await chmod(this.#socket.path, 0o600);
        const socketStat = await lstat(this.#socket.path);
        if (!socketStat.isSocket() || socketStat.isSymbolicLink() || socketStat.uid !== process.getuid()
          || socketStat.nlink !== 1 || (socketStat.mode & 0o7777) !== 0o600) throw new Error("Unsafe private Desktop socket.");
        this.#socket.dev = socketStat.dev; this.#socket.ino = socketStat.ino;
        // Logical HTTP authority only. Private controls never use TCP.
        this.#port = PREFERRED_PORT;
      } else {
        await new Promise<void>((resolve, reject) => {
          const fallback = () => { http.once("error", reject); http.listen(0, "127.0.0.1", resolve); };
          http.once("error", fallback);
          http.listen(PREFERRED_PORT, "127.0.0.1", () => { http.removeListener("error", fallback); resolve(); });
        });
        this.#port = (http.address() as AddressInfo).port;
      }
      if (this.#stopping || generation !== this.#generation) throw new Error("Desktop controls stopped during startup.");
      if (this.control && this.#socket !== null) this.#socketListener?.(this.#socket.path);
      return this.url!;
    } catch (error) {
      await this.#stopOnce();
      throw error;
    }
  }

  async #handleMarketConnect(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const handler = this.#marketConnect;
    const json = (status: number, body: unknown) =>
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    // Only on the private socket, never on a TCP test listener.
    if (!this.control || this.#socket === null || handler === null) { response.writeHead(404).end(); return; }
    if (request.headers.host !== `127.0.0.1:${this.#port}` || request.headers.origin !== undefined) { response.writeHead(403).end(); return; }
    if (request.method === "GET") { json(200, { protocol: 1, challenge: handler.challenge() }); return; }
    if (request.method === "DELETE") {
      const authorization = request.headers.authorization ?? "";
      if (authorization.startsWith("Bearer ")) handler.release(authorization.slice("Bearer ".length));
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "POST") { response.writeHead(405, { Allow: "POST, DELETE" }).end(); return; }
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) { response.writeHead(413).end(); return; }
    }
    let proof: Record<string, unknown>;
    try { proof = JSON.parse(body); if (!proof || typeof proof !== "object") throw new Error(); } catch { json(400, { message: "Not JSON." }); return; }
    const answer = typeof proof.ticket === "string" && handler.attach ? await handler.attach(proof.ticket) : handler.authenticate(proof);
    if (answer.ok) json(200, { token: answer.token });
    else json(403, { message: answer.message });
  }

  #marketOnlyFor(authorization: string): OutsideBinding | undefined {
    if (this.#marketOnly.size === 0 || !authorization.startsWith("Bearer ")) return undefined;
    return this.#marketOnly.get(authorization.slice("Bearer ".length));
  }

  async #handleAuthority(request: IncomingMessage, response: ServerResponse, generation: number): Promise<void> {
    const provider = this.#authorityProof;
    if (!this.control || provider === null) { response.writeHead(404).end("not found"); return; }
    const hosts = [`127.0.0.1:${this.#port}`, `localhost:${this.#port}`];
    const origin = request.headers.origin;
    if (!hosts.includes(request.headers.host ?? "") ||
      (origin !== undefined && !hosts.some(host => origin === `http://${host}`))) {
      response.writeHead(403).end("authority request rejected"); return;
    }
    if (request.url !== "/mcp/authority") { response.writeHead(400).end("authority request rejected"); return; }
    if (request.method !== "POST") { response.writeHead(405, { Allow: "POST" }).end("authority request rejected"); return; }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
      response.writeHead(415).end("authority request rejected"); return;
    }
    if (Number(request.headers["content-length"] ?? 0) > MAX_AUTHORITY_BODY_BYTES) {
      response.writeHead(413, { Connection: "close" }).end("authority request rejected"); return;
    }
    const challenge = authorityChallengeSchema.safeParse(await readJsonBody(request, MAX_AUTHORITY_BODY_BYTES));
    if (!challenge.success) { response.writeHead(400).end("authority request rejected"); return; }
    if (this.#stopping || generation !== this.#generation || provider !== this.#authorityProof) {
      response.writeHead(503).end("authority proof unavailable"); return;
    }
    const binding = [...this.#owners.values()].find(entry =>
      createHash("sha256").update(`Bearer ${entry.token}`).digest("hex") === challenge.data.authorizationHash);
    if (!binding) { response.writeHead(403).end("authority request rejected"); return; }
    // No await between finding a live entry and deriving its existing native
    // config: this lookup cannot mint an owner from untrusted request data.
    const config = this.sessionConfig(binding.owner);
    const proof = await provider(config, challenge.data.nonce);
    if (this.#stopping || generation !== this.#generation || provider !== this.#authorityProof) {
      response.writeHead(503).end("authority proof unavailable"); return;
    }
    if (![...this.#owners.values()].includes(binding)) {
      response.writeHead(403).end("authority request rejected"); return;
    }
    if (!proof || typeof proof.signature !== "string" || proof.signature.length === 0 || proof.signature.length > 2048) {
      response.writeHead(500).end("authority proof unavailable"); return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify({ signature: proof.signature }));
  }

  async #handle(
    request: IncomingMessage,
    response: ServerResponse,
    generation: number,
    binding?: Binding,
    port = this.#port,
  ): Promise<void> {
    const sessionId = request.headers["mcp-session-id"];
    const existing =
      typeof sessionId === "string" ? this.#sessions.get(sessionId) : undefined;
    if (existing !== undefined) {
      if (this.control && (typeof sessionId !== "string" || this.#transportTokens.get(sessionId) !== binding?.token)) {
        response.writeHead(403).end("transport belongs to another session"); return;
      }
      await existing.handleRequest(request, response);
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(400).end("missing or unknown mcp-session-id");
      return;
    }
    // A fresh initialize: give this client its own transport and server so
    // several clients (daemon sessions, tools) can connect independently.
    const body = await readJsonBody(request);
    // A slow initialize body may finish after stop or even a later start.
    if (this.#stopping || generation !== this.#generation) {
      response.writeHead(503, { Connection: "close" }).end("mcp server stopping");
      return;
    }
    if (this.control && !this.#live(binding)) {
      response.writeHead(401).end("revoked Desktop binding"); return;
    }
    const transport = new StreamableHTTPServerTransport({
      maxRequestBodySize: MAX_MCP_BODY_BYTES,
      sessionIdGenerator: () => randomUUID(),
      enableDnsRebindingProtection: true,
      allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
      onsessioninitialized: (id: string) => {
        if (this.#stopping || generation !== this.#generation ||
          (this.control && !this.#live(binding))) {
          void transport.close().catch(() => {});
          return;
        }
        this.#sessions.set(id, transport);
        if (binding) this.#transportTokens.set(id, binding.token);
      },
    });
    this.#transports.add(transport);
    transport.onclose = () => {
      this.#transports.delete(transport);
      const id = transport.sessionId;
      if (id !== undefined) this.#sessions.delete(id);
      if (id !== undefined) this.#transportTokens.delete(id);
    };
    await this.#buildServer(binding).connect(transport);
    if (this.#stopping || generation !== this.#generation ||
      (this.control && !this.#live(binding))) {
      await transport.close();
      return;
    }
    await transport.handleRequest(request, response, body);
  }

  /**
   * Register with the daemon so every session sees the browser tools.
   * Re-adding is idempotent: the previous entry is removed first because
   * the port and token change on each launch.
   */
  registerWithDaemon(): Promise<void> {
    // Private mode is attached by DaemonBridge before each session's first
    // local turn. Never overwrite another Desktop's global configuration.
    if (this.control) return Promise.resolve();
    if (this.#registrationRun !== null) return this.#registrationRun;
    this.#registrationRun = this.#registerWithDaemonOnce().finally(() => {
      this.#registrationRun = null;
    });
    return this.#registrationRun;
  }

  async #registerWithDaemonOnce(): Promise<void> {
    const url = this.url;
    if (url === null) return;
    for (const name of [SERVER_NAME, ...LEGACY_SERVER_NAMES]) {
      await this.runCli(["mcp", "remove", name]).catch(() => "");
    }
    await this.runCli([
      "mcp",
      "add-json",
      SERVER_NAME,
      JSON.stringify({
        type: "http",
        url,
        headers: { Authorization: `Bearer ${this.#token}` },
        virtual_no_fs_write_tools: VIRTUAL_NO_FS_WRITE_TOOLS,
      }),
    ]);
  }

  stop(): Promise<void> {
    if (this.#stopRun !== null) return this.#stopRun;
    if (!this.#messageHttp && this.#http === null && this.#transports.size === 0 && this.#startRun === null && this.#socket === null) return Promise.resolve();
    this.#stopping = true;
    this.#generation += 1;
    const starting = this.#startRun;
    this.#stopRun = (async () => { await starting?.catch(() => {}); await this.#stopOnce(); })().finally(() => { this.#stopRun = null; });
    return this.#stopRun;
  }

  async #stopOnce(): Promise<void> {
    this.#messageBindings.clear();
    await this.#messagePort?.catch(() => {});
    const servers = [this.#http, this.#messageHttp];
    this.#messageHttp = undefined;
    this.#messagePort = undefined;
    const wasUrl = this.url;
    if (wasUrl !== null) this.#socketListener?.(null);
    this.#http = null;
    this.#port = 0;
    const transports = [...this.#transports];
    this.#transports.clear();
    this.#sessions.clear();
    this.#transportTokens.clear();
    this.#owners.clear();
    this.#marketOnly.clear();
    // http.close waits for SSE requests to end. Close the owning MCP
    // transports first, including idle streams and initializing sessions.
    await settleBefore(Promise.allSettled(transports.map(transport =>
      Promise.resolve().then(() => transport.close()))), MCP_TRANSPORT_CLOSE_MS);
    for (const http of servers) if (http) {
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = (): void => {
          if (finished) return;
          finished = true;
          clearTimeout(deadline);
          resolve();
        };
        const deadline = setTimeout(() => {
          // Slow request bodies and broken transports can still own sockets.
          // The socket fallback also covers older Node HTTP implementations.
          try { http.closeAllConnections?.(); } catch { /* Socket fallback below. */ }
          for (const socket of this.#connections) socket.destroy();
          this.#connections.clear();
          finish();
        }, MCP_HTTP_CLOSE_MS);
        try {
          http.close(finish);
          http.closeIdleConnections?.();
        } catch { finish(); }
      });
    }
    const socket = this.#socket;
    this.#socket = null;
    if (this.#closeWindowsPipe) { this.#closeWindowsPipe(); this.#closeWindowsPipe = undefined; }
    else if (socket !== null) {
      // Never unlink an existing instance, symlink, replacement directory or
      // unrelated file. The HTTP server normally removes its own socket.
      const directory = await lstat(socket.directory);
      if (!directory.isDirectory() || directory.isSymbolicLink() || directory.dev !== socket.directoryDev || directory.ino !== socket.directoryIno) {
        throw new Error("Private Desktop socket directory was replaced; cleanup refused.");
      }
      try {
        const entry = await lstat(socket.path);
        if (!entry.isSocket() || entry.isSymbolicLink() || entry.dev !== socket.dev || entry.ino !== socket.ino) throw new Error("Private Desktop socket was replaced; cleanup refused.");
        await unlink(socket.path);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await rmdir(socket.directory);
    }
    // Only clear the registration when it still points at this instance:
    // another running window may own it now, and removing that would
    // silently strip the browser tools from its sessions.
    if (this.control) return;
    const current = await this.runCli(["mcp", "get", SERVER_NAME]).catch(() => "");
    if (wasUrl !== null && current.includes(wasUrl)) {
      await this.runCli(["mcp", "remove", SERVER_NAME]).catch(() => "");
    }
  }
}

/** Read and parse a JSON request body (needed for initialize detection). */
async function readJsonBody(request: IncomingMessage, maxBytes = MAX_MCP_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxBytes) throw new RangeError("MCP request body too large");
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}
