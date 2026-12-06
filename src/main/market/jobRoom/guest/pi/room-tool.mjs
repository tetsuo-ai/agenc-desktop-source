import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Type } from "typebox";

const exec = promisify(execFile);

export default function roomTool(pi) {
  pi.registerTool({
    name: "room_bash",
    label: "Job room command",
    description: "Run one foreground shell command in the job room.",
    parameters: Type.Object({ command: Type.String() }, { additionalProperties: false }),
    async execute(toolCallId, { command }, signal, _update, ctx) {
      const allowed = await ctx.ui.confirm("Run this job room command", JSON.stringify({ toolCallId, command }));
      if (allowed !== true || signal?.aborted) throw new Error("The job room refused this command.");
      const { stdout, stderr } = await exec("/bin/bash", ["-c", command], {
        cwd: "/work", env: { HOME: "/work", PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
        signal, maxBuffer: 65536, timeout: 120000, killSignal: "SIGKILL",
      });
      return { content: [{ type: "text", text: (stdout + stderr) || "Done." }], details: {} };
    },
  });
}
