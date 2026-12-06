import { randomUUID } from "node:crypto";
import { object } from "./profiles.js";

const name = "run_command";
function bad(): never {
  throw new Error("Unsupported Gemini tool.");
}
export const geminiTool = {
  functionDeclarations: [
    {
      name,
      description: "Run a short foreground shell command in the job room.",
      parameters: {
        type: "OBJECT",
        properties: { CommandLine: { type: "STRING" } },
        required: ["CommandLine"],
      },
    },
  ],
};

// Keep provider signatures and original arguments on the host. Only a checked command reaches the CLI.
export function geminiCommands() {
  const issued = new Map<
    string,
    { functionCall: { name: string; args: { CommandLine: string }; id?: string }; thoughtSignature?: string }
  >();
  return {
    propose(part: Record<string, unknown>, bound: (cmd: string) => string) {
      const call = part.functionCall;
      if (
        !object(call) ||
        call.name !== name ||
        !object(call.args) ||
        Object.keys(call.args).length !== 1 ||
        typeof call.args.CommandLine !== "string"
      )
        return bad();
      const signature = part.thoughtSignature;
      if (signature !== undefined && (typeof signature !== "string" || signature.length > 65536))
        return bad();
      if (call.id !== undefined && (typeof call.id !== "string" || call.id.length > 256)) return bad();
      const id = "call_" + randomUUID().replaceAll("-", "");
      // Repeated commands can have different provider signatures. Keep each history entry distinct.
      const command = bound(call.args.CommandLine) + " # " + id;
      const args = {
        CommandLine: command,
        WaitMsBeforeAsync: 10000,
        IsDaemon: false,
        toolSummary: "Run the room command",
      };
      const upstream = {
        functionCall: {
          name,
          args: { CommandLine: call.args.CommandLine },
          ...(typeof call.id === "string" && { id: call.id }),
        },
        ...(signature !== undefined && { thoughtSignature: signature }),
      };
      issued.set(command, upstream);
      return { part: { functionCall: { name, args } }, ticket: { id, command } };
    },
    history(part: Record<string, unknown>) {
      const call = part.functionCall;
      if (
        !object(call) ||
        call.name !== name ||
        !object(call.args) ||
        typeof call.args.CommandLine !== "string"
      )
        return bad();
      return issued.get(call.args.CommandLine) ?? bad();
    },
  };
}
