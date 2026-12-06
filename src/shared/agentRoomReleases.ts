import claudeX64 from "../../packaging/job-room-images/claude-code/x86_64.json";
import claudeArm from "../../packaging/job-room-images/claude-code/aarch64.json";
import codexX64 from "../../packaging/job-room-images/codex/x86_64.json";
import codexArm from "../../packaging/job-room-images/codex/aarch64.json";
import grokX64 from "../../packaging/job-room-images/grok/x86_64.json";
import grokArm from "../../packaging/job-room-images/grok/aarch64.json";
import opencodeX64 from "../../packaging/job-room-images/opencode/x86_64.json";
import opencodeArm from "../../packaging/job-room-images/opencode/aarch64.json";
import hermesX64 from "../../packaging/job-room-images/hermes/x86_64.json";
import hermesArm from "../../packaging/job-room-images/hermes/aarch64.json";
import antigravityX64 from "../../packaging/job-room-images/antigravity/x86_64.json";
import antigravityArm from "../../packaging/job-room-images/antigravity/aarch64.json";
import piX64 from "../../packaging/job-room-images/pi/x86_64.json";
import piArm from "../../packaging/job-room-images/pi/aarch64.json";
export const agentRoomReleases = {
  "claude-code": { x86_64: claudeX64, aarch64: claudeArm },
  codex: { x86_64: codexX64, aarch64: codexArm },
  grok: { x86_64: grokX64, aarch64: grokArm },
  opencode: { x86_64: opencodeX64, aarch64: opencodeArm },
  hermes: { x86_64: hermesX64, aarch64: hermesArm },
  antigravity: { x86_64: antigravityX64, aarch64: antigravityArm },
  pi: { x86_64: piX64, aarch64: piArm },
};
