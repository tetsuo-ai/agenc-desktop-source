import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { SessionMcpServerConfig } from "../../vendor/agenc-sdk/protocol.js";
import type { BrowserMcpServer } from "../browserMcp.js";
import type { MarketHost } from "../market/marketHost.js";

const sessions = new Map<string, () => void>();
export function closeNativeMarketSessions() {
  for (const close of sessions.values()) close();
  sessions.clear();
}

/** Core's general session-local stdio transport works on Windows. Give it
 * only Market. The privileged Unix Desktop-control overlay stays separate. */
export function nativeMarketConfig(
  server: BrowserMcpServer,
  host: MarketHost,
  session: string,
  project: string,
  directory: string,
  node: string,
  script: string,
): SessionMcpServerConfig {
  const id =
    "native-" +
    createHash("sha256")
      .update(JSON.stringify([session, project]))
      .digest("hex");
  sessions.get(id)?.();
  const binding = server.marketOnlyBinding({
    label: "AgenC chat",
    nativeSession: id,
    nativeChat: session,
    market: { agentConnection: () => host.agentConnection(project) },
  });
  const folder = join(directory, "native-market");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, randomUUID() + ".json");
  try {
    writeFileSync(
      file,
      JSON.stringify({ socketPath: binding.socketPath, token: binding.token }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    binding.revoke();
    throw error;
  }
  sessions.set(id, () => {
    binding.revoke();
    rmSync(file, { force: true });
  });
  return {
    name: "agenc-market",
    transport: "stdio",
    command: node,
    args: [script, "--native", file],
    required: true,
  };
}
