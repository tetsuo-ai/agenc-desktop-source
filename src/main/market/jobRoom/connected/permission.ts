import { mayRun } from "../job.js";
import { MAX_COMMAND_BYTES } from "../room.js";
import { NO_DOORS } from "../doors.js";
import { ROOM_TOOL_DISPATCH_NAME } from "../toolServer.js";

export function roomPermission(name: unknown, input: unknown, seconds: number) {
  const deny = { behavior: "deny" as const, message: "This tool is unavailable in the job room." };
  if (name !== "Bash" || !input || typeof input !== "object" || seconds < 1) return deny;
  const args = input as Record<string, unknown>;
  if (
    Object.keys(args).some(
      (key) =>
        !["command", "description", "timeout", "run_in_background", "dangerouslyDisableSandbox"].includes(
          key,
        ),
    ) ||
    args.run_in_background ||
    args.dangerouslyDisableSandbox ||
    typeof args.command !== "string" ||
    !args.command.trim() ||
    Buffer.byteLength(args.command) > MAX_COMMAND_BYTES ||
    !mayRun(ROOM_TOOL_DISPATCH_NAME, args, NO_DOORS, 0).allow
  )
    return deny;
  const timeout =
    typeof args.timeout === "number" && Number.isFinite(args.timeout) ? Math.floor(args.timeout) : 120_000;
  return {
    behavior: "allow" as const,
    updatedInput: { command: args.command, timeout: Math.max(1, Math.min(timeout, 600_000, seconds * 1000)) },
  };
}
