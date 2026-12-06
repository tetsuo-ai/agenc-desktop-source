import { agentRoomReleases as releases } from "../../shared/agentRoomReleases.js";
import type { AgentImageId } from "../../shared/agentRoomImage.js";
import { imageGroups } from "../../shared/agentRoomImage.js";
import { readAgentRoomPin } from "./agentRoomImages.js";
import { PINNED_ROOM_MANIFESTS, roomArch } from "./jobRoomFiles.js";
import { acpPins } from "./jobRoom/acp/images.js";
import { agentPins, codexPins } from "./jobRoom/connected/images.js";
import { piPins } from "./jobRoom/pi/images.js";

const pins = { "claude-code": agentPins, codex: codexPins, acp: acpPins, pi: piPins };

export function agentRoomCatalog(cpu: string, env: NodeJS.ProcessEnv) {
  const arch = roomArch(cpu);
  if (!arch) return [];
  return (Object.keys(releases) as AgentImageId[]).flatMap((id) => {
    try {
      return [
        readAgentRoomPin(
          id,
          arch,
          releases[id][arch],
          PINNED_ROOM_MANIFESTS[arch],
          pins[imageGroups[id]][arch],
          env,
        ),
      ];
    } catch {
      // A build can carry a local image with no matching release.
      return [];
    }
  });
}
