import { createHash, randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { copyFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { listenWindowsPipe } from "../../vendor/agenc-wallet/windows-pipe.js";
import type { ConfinementPlan, ConfinedCommand } from "./confinement.js";
import type { MarketOnlyBindingHandle } from "../browserMcp.js";

import { resolvePrivateCoreRuntime } from "../privateCoreRuntime.js";
import type { BridgeCommand } from "./harnesses.js";

export function stageWindowsBridge(
  directory: string,
  bridge: BridgeCommand,
): BridgeCommand {
  const runtime = resolvePrivateCoreRuntime();
  if (!runtime || !bridge.args[0])
    throw new Error(
      "Install the bundled Windows Market runtime to open this chat.",
    );
  const node = join(directory, "node.exe");
  copyFileSync(runtime.nodeCommand, node);
  for (const name of [
    "market-bridge.mjs",
    "paired-client.mjs",
    "purchase-intent.mjs",
    "market-tools.json",
  ]) {
    copyFileSync(join(dirname(bridge.args[0]), name), join(directory, name));
  }
  return {
    command: node,
    args: [join(directory, "market-bridge.mjs")],
    env: {},
  };
}

export const windowsProfile = (project: string, harness: string) =>
  "AgenC.OA" +
  createHash("sha256")
    .update(JSON.stringify([win32.normalize(project).toLowerCase(), harness]))
    .digest("hex")
    .slice(0, 24);

export function windowsLauncher(): string {
  const bundled = join(
    process.resourcesPath ?? "",
    "outside-agents",
    "market-appcontainer.exe",
  );
  return existsSync(bundled)
    ? bundled
    : join(
        process.cwd(),
        "packaging",
        "windows-market",
        "market-appcontainer.exe",
      );
}

export function windowsCommand(
  plan: ConfinementPlan,
  program: { file: string; args: readonly string[] },
  helper: string,
): ConfinedCommand {
  const parentOf = (a: string, b: string) => {
    const rel = win32.relative(a, b);
    return (
      !rel ||
      (!win32.isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\"))
    );
  };
  const protect = [
    plan.home,
    plan.userDataPath,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    plan.configDir,
    ...(plan.extraDenied ?? []),
  ].filter((v): v is string => !!v && win32.isAbsolute(v));
  if (
    !win32.isAbsolute(plan.cwd) ||
    !/^[A-Z]:\\/i.test(plan.cwd) ||
    !/\.exe$/i.test(program.file) ||
    protect.some((p) => parentOf(plan.cwd, p)) ||
    [
      plan.userDataPath,
      process.env.SystemRoot,
      process.env.LOCALAPPDATA,
      process.env.APPDATA,
    ].some((p) => p && parentOf(p, plan.cwd))
  )
    throw new Error(
      "Choose a separate project folder and an installed Windows executable.",
    );
  return {
    file: helper,
    args: [
      windowsProfile(plan.cwd, plan.harness),
      plan.cwd,
      plan.configDir,
      realpathSync(program.file),
      ...program.args,
    ],
    files: [],
    unset: [],
  };
}

/** The precompiled AppContainer pipe listener, beside market-appcontainer.exe. */
export function windowsPipeHelper(): string {
  const bundled = join(
    process.resourcesPath ?? "",
    "outside-agents",
    "market-pipe.exe",
  );
  return existsSync(bundled)
    ? bundled
    : join(process.cwd(), "packaging", "windows-market", "market-pipe.exe");
}

/** What the person reads when that listener cannot start. */
export const PIPE_HELPER_FAILED =
  "This agent cannot open on this PC because the Windows pipe helper did not start. AgenC chat and Market still work.";

/** The AppContainer gets its own listener. Its bearer(s) work only on the Market and permission servers assigned to this launch. */
export async function windowsBridge(
  project: string,
  harness: string,
  binding: MarketOnlyBindingHandle,
  extra: readonly MarketOnlyBindingHandle[],
) {
  const socketPath =
    "\\\\.\\pipe\\LOCAL\\agenc-market-" + randomBytes(16).toString("hex");
  const allowed = new Set([binding, ...extra].map((b) => "Bearer " + b.token));
  const http = createServer((input, out) => {
    if (
      input.url !== "/mcp" ||
      !["GET", "POST", "DELETE"].includes(input.method ?? "") ||
      !allowed.has(input.headers.authorization ?? "")
    ) {
      out.writeHead(403).end();
      return;
    }
    const upstream = request(
      {
        socketPath: binding.socketPath,
        method: input.method,
        path: "/mcp",
        headers: {
          host: "127.0.0.1:43117",
          accept: "application/json, text/event-stream",
          authorization: input.headers.authorization,
          "content-type": "application/json",
          ...(input.headers["mcp-session-id"] && {
            "mcp-session-id": input.headers["mcp-session-id"],
          }),
          ...(input.headers["mcp-protocol-version"] && {
            "mcp-protocol-version": input.headers["mcp-protocol-version"],
          }),
        },
      },
      (answer) => {
        out.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(out);
      },
    );
    upstream.on("error", () => {
      if (!out.headersSent) out.writeHead(502);
      out.end();
    });
    out.on("close", () => upstream.destroy());
    input.pipe(upstream);
  });
  let stop: () => void;
  try {
    stop = await listenWindowsPipe(
      socketPath,
      (s) => http.emit("connection", s),
      windowsProfile(project, harness),
      { helper: process.env.AGENC_MARKET_PIPE_HELPER || windowsPipeHelper() },
    );
  } catch (error) {
    if ((error as Error | undefined)?.name === "PipeHelperUnavailable")
      throw new Error(PIPE_HELPER_FAILED);
    throw error;
  }
  return { socketPath, stop };
}
