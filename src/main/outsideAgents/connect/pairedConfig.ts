import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MethodResult } from "../../../vendor/agenc-wallet/protocol.js";
import type { MarketHost } from "../../market/marketHost.js";
import type { BridgeCommand } from "../harnesses.js";
import { OUTSIDE_AGENT_SCOPE_PREFIX } from "../../../shared/market.js";

export interface PairInput {
  label: string;
  project: string;
  agentId?: string;
  access: "read" | "trade";
}

export async function pairConfig(
  host: MarketHost,
  input: PairInput,
  bridge: BridgeCommand,
  userData: string,
) {
  if (
    !input ||
    typeof input.label !== "string" ||
    typeof input.project !== "string" ||
    !input.label.trim() ||
    !input.project.trim() ||
    input.label.length > 60 ||
    input.project.length > 120 ||
    !["read", "trade"].includes(input.access)
  )
    throw new Error("Enter a client and project name and choose access.");
  const directory = join(userData, "market-installations");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const agentId =
    input.agentId ??
    (
      await host.outsideAgentConnection({
        scope: OUTSIDE_AGENT_SCOPE_PREFIX + randomUUID(),
        name: input.label.trim() + " · " + input.project.trim(),
      })
    ).agentId;
  const network = host.callScope();
  const answer = await host.call("connections.invite", {
    label: input.label,
    project: input.project,
    agentId,
    access: input.access,
  });
  if (!answer.ok) throw new Error(answer.error.message);
  const { code, ...invitation } =
    answer.result as MethodResult<"connections.invite">;
  const file = join(directory, invitation.id + ".pair.json");
  try {
    writeFileSync(file, JSON.stringify(invitation), {
      flag: "wx",
      mode: 0o600,
    });
    writeFileSync(file + ".code", code, { flag: "wx", mode: 0o600 });
  } catch (error) {
    await host.call("connections.revoke", { id: invitation.id });
    throw error;
  }
  return {
    network,
    id: invitation.id,
    expiresAt: invitation.expiresAt,
    config: {
      command: bridge.command,
      args: [...bridge.args, "--paired", file],
      env: bridge.env,
    },
  };
}
