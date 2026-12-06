import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { piPins } from "../pi/images.js";
import { join } from "node:path";
import arm from "../../../../../packaging/job-room-acp/aarch64.json";
import linux from "../../../../../packaging/job-room-acp/x86_64.json";
import type { PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { agentPins, codexPins } from "../connected/images.js";
import { isCodexChoice } from "../../../../shared/paidAgent.js";
import { inspectRoomAssets, loadRoomAssets } from "../room.js";
import type { RoomPins } from "../pins.js";

export const acpPins: RoomPins = {
  aarch64: { ...arm, arch: "aarch64" },
  x86_64: { ...linux, arch: "x86_64" },
};
type Arch = "aarch64" | "x86_64";
function location(base: string, arch: Arch, agent: PaidRoomAgent) {
  if (isPiRoomAgent(agent)) return [join(base, "pi"), arch, piPins[arch]] as const;
  const claude = agent === "claude-code";
  const codex = isCodexChoice(agent);
  return [join(base, claude ? "claude-code" : codex ? "codex" : "acp"), arch, (claude ? agentPins : codex ? codexPins : acpPins)[arch]] as const;
}
export function loadPaidImage(base: string, arch: Arch, agent: PaidRoomAgent) {
  return loadRoomAssets(...location(base, arch, agent));
}
export function paidImagePresent(base: string, agent: PaidRoomAgent, arch = process.arch) {
  if (arch !== "x64" && arch !== "arm64") return false;
  try {
    inspectRoomAssets(...location(base, arch === "x64" ? "x86_64" : "aarch64", agent));
    return true;
  } catch {
    return false;
  }
}
