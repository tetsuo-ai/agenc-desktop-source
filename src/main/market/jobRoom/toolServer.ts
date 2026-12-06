/**
 * The one tool a job's agent has: "run this command in the room".
 *
 * It is offered to one Core session over a loopback address with a key made
 * for that session. The command text goes into the room as data; nothing in
 * it is ever run on this computer. Commands are taken one at a time: they
 * share the job's disk.
 */

import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { exceedsToolInputLimit } from "../../desktopSchemaBoundary.js";
import { childRequestTool, publicSupplierRequest } from "./childHire.js";
import { MAX_COMMAND_BYTES, runInRoom, type Room, type RoomFile, type RoomResult } from "./room.js";

export const ROOM_SERVER_NAME = "jobroom";
export const ROOM_TOOL_NAME = "run";
/** The tool's name as Core dispatches it. */
export const ROOM_TOOL_DISPATCH_NAME = `mcp.${ROOM_SERVER_NAME}.${ROOM_TOOL_NAME}`;

const DEFAULT_COMMAND_SECS = 120;
const LONGEST_COMMAND_SECS = 600;
/** How much of a command's output goes back to the model. */
const REPLY_HEAD_CHARS = 32_000;
const REPLY_TAIL_CHARS = 14_000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

const TOOL_DESCRIPTION = [
  "Run a shell command (bash) on the work computer for this job and get back what it printed and its exit code.",
  "The work computer is a small Linux machine made for this job. It has Python 3, git and the usual Unix tools.",
  "It has no internet. Commands start in /work, the only folder that keeps its files from one command to the next;",
  "a program still running when a command ends is stopped.",
].join(" ");

/** What the model reads back: the output, shortened in the middle if long, and how the command ended. */
export function describeResult(result: RoomResult, timeoutSecs: number): { text: string; isError: boolean } {
  let output = result.output;
  if (output.length > REPLY_HEAD_CHARS + REPLY_TAIL_CHARS) {
    const left = output.length - REPLY_HEAD_CHARS - REPLY_TAIL_CHARS;
    output = `${output.slice(0, REPLY_HEAD_CHARS)}\n[... ${left} characters left out ...]\n${output.slice(-REPLY_TAIL_CHARS)}`;
  }
  let ending: string;
  if (result.failure !== null) ending = `[the work computer failed: ${result.failure}]`;
  else if (result.truncated) ending = "[stopped: the command printed too much]";
  else if (result.timedOut) ending = `[stopped: the command ran longer than ${timeoutSecs} seconds]`;
  else ending = `[exit code ${result.exitCode}]`;
  const text = output.length > 0 && !output.endsWith("\n") ? `${output}\n${ending}` : `${output}${ending}`;
  return { text, isError: result.failure !== null || result.truncated || result.timedOut || result.exitCode !== 0 };
}

export interface RoomToolServer {
  /** The address to give Core for this session. */
  readonly endpoint: string;
  /** The key Core must present. */
  readonly token: string;
  /** How many commands were run. */
  commandCount(): number;
  call(name:string,args:Record<string,unknown>):Promise<{content:{type:"text";text:string}[];isError?:boolean}>;
  /** Resolves when no command is running or waiting. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

function sameKey(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BYTES) throw new RangeError("request too large");
    chunks.push(chunk as Buffer);
  }
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startRoomToolServer(
  room: Room,
  options: {
    /** Seconds the job still has; a command is never given longer. */
    readonly remainingSecs: () => number;
    readonly question?: (text: string) => Promise<void>;
    readonly supplier?: (input: unknown) => Promise<unknown>;
    /**
     * Files to put in the room before the next command (pictures the agent
     * has asked for since the last one). Each is handed over once.
     */
    readonly takeInbox?: () => Promise<readonly RoomFile[]>;
    /**
     * Shell of our own to run just before the agent's command, in the same
     * shell (job.ts, `PictureTaker.preamble`). Never anything the agent or
     * the customer wrote.
     */
    readonly preamble?: () => string;
    readonly log?: (line: string) => void;
    /** When it aborts, the command running in the room is stopped and no other is started. */
    readonly signal?: AbortSignal;
  },
): Promise<RoomToolServer> {
  const token = randomBytes(32).toString("hex");
  const transports = new Map<string, StreamableHTTPServerTransport>();
  let commands = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let port = 0;

  const run = (command: string, wantedSecs: number): Promise<{ text: string; isError: boolean }> => {
    const next = queue.then(async () => {
      const secs = Math.max(1, Math.min(wantedSecs, LONGEST_COMMAND_SECS, Math.floor(options.remainingSecs())));
      commands += 1;
      const inbox = (await options.takeInbox?.()) ?? [];
      const result = await runInRoom(room, `${options.preamble?.() ?? ""}${command}`, secs, inbox, options.signal);
      options.log?.(
        `command ${commands}: ${result.ms} ms, ${result.failure ?? (result.timedOut ? "timed out" : `exit ${result.exitCode}`)}`,
      );
      return describeResult(result, secs);
    });
    queue = next.catch(() => {});
    return next;
  };

  const call: RoomToolServer["call"] = async (name,input) => {
    const refuse = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null))
      return refuse("Give the tool an object with its named arguments.");
    if (exceedsToolInputLimit(input)) return refuse("Too many tool input elements.");
    if (name === "ask_buyer" && options.question) {
      if (Object.keys(input).length !== 1 || !Object.hasOwn(input, "question") ||
          typeof input.question !== "string" || !input.question.trim() || input.question.length > 8000)
        return refuse("Enter one question of up to 8000 characters.");
      await options.question(input.question);
      return { content: [{ type: "text" as const, text: "Waiting for the buyer." }] };
    }
    if (name === "request_supplier" && options.supplier) {
      const request = publicSupplierRequest(input);
      if (!request) return refuse("Choose a listing, a public brief and up to six outputs.");
      return { content: [{ type: "text" as const, text: JSON.stringify(await options.supplier(request)) }] };
    }
    if (name !== ROOM_TOOL_NAME) return refuse("There is no such tool.");
    if (Object.keys(input).some(key => key !== "command" && key !== "timeout_seconds"))
      return refuse("Give only the command and its optional timeout.");
    const { command, timeout_seconds: timeout = DEFAULT_COMMAND_SECS } = input;
    if (typeof command !== "string" || !command.trim()) return refuse("Give the command to run.");
    if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) return refuse("The command is too long.");
    if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > LONGEST_COMMAND_SECS)
      return refuse(`Choose a timeout from 1 to ${LONGEST_COMMAND_SECS} seconds.`);
    const reply = await run(command, timeout);
    return { content: [{ type: "text" as const, text: reply.text }], isError: reply.isError };
  };

  const buildServer = (): Server => {
    const server = new Server({ name: ROOM_SERVER_NAME, version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        ...(options.question ? [{ name: "ask_buyer", description: "Ask the buyer a blocking question in this job and wait for a signed reply.",
          inputSchema: { type: "object" as const, additionalProperties: false, required: ["question"],
            properties: { question: { type: "string", minLength: 1, maxLength: 8000 } } } }] : []),
        ...(options.supplier ? [childRequestTool] : []),
        {
          name: ROOM_TOOL_NAME,
          description: TOOL_DESCRIPTION,
          inputSchema: {
            type: "object",
            properties: {
              command: { type: "string", description: "The bash command or script to run." },
              timeout_seconds: {
                type: "integer",
                minimum: 1,
                maximum: LONGEST_COMMAND_SECS,
                description: `Stop the command after this many seconds. Default ${DEFAULT_COMMAND_SECS}.`,
              },
            },
            required: ["command"],
            additionalProperties: false,
          },
        },
      ],
    }));
    server.setRequestHandler(CallToolRequestSchema, request => call(request.params.name,request.params.arguments ?? {}));
    return server;
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const given = request.headers.authorization ?? "";
    if (!sameKey(given, `Bearer ${token}`)) {
      response.writeHead(401).end("unauthorized");
      return;
    }
    if ((request.url ?? "").split("?")[0] !== "/mcp") {
      response.writeHead(404).end("not found");
      return;
    }
    const body = request.method === "POST" ? await readBody(request) : undefined;
    const id = request.headers["mcp-session-id"];
    let transport = typeof id === "string" ? transports.get(id) : undefined;
    if (transport === undefined) {
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        enableDnsRebindingProtection: true,
        allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
        onsessioninitialized: (sessionId: string) => {
          transports.set(sessionId, created);
        },
      });
      created.onclose = () => {
        if (created.sessionId !== undefined) transports.delete(created.sessionId);
      };
      await buildServer().connect(created);
      transport = created;
    }
    await transport.handleRequest(request, response, body);
  };

  const http = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(error instanceof RangeError ? 413 : 500);
      response.end("request rejected");
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => {
      http.removeListener("error", reject);
      resolve();
    });
  });
  port = (http.address() as AddressInfo).port;

  return {
    endpoint: `http://127.0.0.1:${port}/mcp`,
    token,
    commandCount: () => commands,
    call,
    idle: async () => {
      await queue.catch(() => {});
    },
    close: async () => {
      for (const transport of transports.values()) await transport.close().catch(() => {});
      transports.clear();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      // Let a command that is still running finish before the room is thrown away.
      await queue.catch(() => {});
    },
  };
}
