import { geminiCommands, geminiTool } from "./geminiCommand.js";
import { acpProfiles, count, geminiModel, object } from "./profiles.js";

function bad(): never {
  throw new Error("Unsupported Gemini request.");
}
export function geminiInput(b: Record<string, unknown>, commands: ReturnType<typeof geminiCommands>) {
  if (
    Object.keys(b).some(
      (k) =>
        ![
          "contents",
          "systemInstruction",
          "system_instruction",
          "generationConfig",
          "tools",
          "toolConfig",
        ].includes(k),
    )
  )
    return bad();
  if (!Array.isArray(b.contents) || !b.contents.length || b.contents.length > 1024) return bad();
  let expectingResult = false;
  let upstreamId: string | undefined;
  const content = (m: unknown, role: unknown) => {
    if (!object(m) || !Array.isArray(m.parts)) return bad();
    return m.parts.map((p) => {
      if (!object(p)) return bad();
      if (typeof p.text === "string" && Object.keys(p).every((k) => k === "text")) return { text: p.text };
      if (role === "model" && "functionCall" in p && !expectingResult) {
        expectingResult = true;
        const prior = commands.history(p);
        upstreamId = prior.functionCall.id;
        return prior;
      }
      const result = p.functionResponse;
      if (
        role === "user" &&
        expectingResult &&
        object(result) &&
        result.name === "run_command" &&
        object(result.response)
      ) {
        expectingResult = false;
        return {
          functionResponse: {
            name: "run_command",
            ...(upstreamId !== undefined && { id: upstreamId }),
            response: { output: JSON.stringify(result.response) },
          },
        };
      }
      return bad();
    });
  };
  const contents = b.contents.map((m) => {
    if (!object(m) || !["user", "model"].includes(String(m.role ?? "user"))) return bad();
    // The CLI labels its command output as model content. Google expects the tool result from the user.
    const result =
      expectingResult &&
      Array.isArray(m.parts) &&
      m.parts.length === 1 &&
      object(m.parts[0]) &&
      "functionResponse" in m.parts[0];
    const role = result ? "user" : (m.role ?? "user");
    return { role, parts: content(m, role) };
  });
  const system = b.systemInstruction ?? b.system_instruction;
  let offer = false;
  if (b.tools !== undefined) {
    if (!Array.isArray(b.tools)) return bad();
    for (const t of b.tools) {
      if (
        !object(t) ||
        Object.keys(t).some((k) => k !== "functionDeclarations" && k !== "function_declarations")
      )
        return bad();
      const list = t.functionDeclarations ?? t.function_declarations;
      if (!Array.isArray(list)) return bad();
      offer ||= list.some((f) => object(f) && f.name === "run_command");
    }
  }
  return {
    contents,
    ...(system !== undefined && { systemInstruction: { parts: content(system, "system") } }),
    ...(offer && { tools: [geminiTool] }),
  };
}
export function geminiResult(
  r: Record<string, unknown>,
  offered: boolean,
  commands: ReturnType<typeof geminiCommands>,
  bound: (cmd: string) => string,
) {
  const u = r.usageMetadata;
  if (!object(u) || !count(u.promptTokenCount) || !count(u.candidatesTokenCount) || !count(u.totalTokenCount))
    return bad();
  const thought = u.thoughtsTokenCount ?? 0;
  if (!count(thought) || u.totalTokenCount !== u.promptTokenCount + u.candidatesTokenCount + thought)
    return bad();
  const output = u.candidatesTokenCount + thought;
  const cached = u.cachedContentTokenCount ?? 0;
  if (!count(cached) || cached > u.promptTokenCount) return bad();
  // Use the published higher tier. A slow host clock cannot extend the lower rate.
  const rate = acpProfiles.antigravity;
  const ticks = (u.promptTokenCount - cached) * rate.input + cached * rate.cached + output * rate.output;
  return {
    input: u.promptTokenCount,
    output,
    ticks,
    reply: () => {
      if (!Array.isArray(r.candidates) || r.candidates.length !== 1) return bad();
      const c = r.candidates[0];
      if (!object(c) || c.finishReason !== "STOP" || !object(c.content) || !Array.isArray(c.content.parts))
        return bad();
      let ticket: { id: string; command: string } | null = null;
      let text = "";
      const parts = [];
      for (const p of c.content.parts) {
        if (!object(p)) return bad();
        if (p.thought === true && typeof p.text === "string") continue;
        if (typeof p.text === "string" && !p.functionCall) {
          text += p.text;
          parts.push({ text: p.text });
          continue;
        }
        if (!offered || ticket || c.content.parts.length !== 1) return bad();
        const command = commands.propose(p, bound);
        ticket = command.ticket;
        parts.push(command.part);
      }
      if (!ticket && !text.trim()) return bad();
      const value = {
        modelVersion: geminiModel,
        candidates: [{ index: 0, finishReason: "STOP", content: { role: "model", parts } }],
        usageMetadata: {
          promptTokenCount: u.promptTokenCount,
          candidatesTokenCount: u.candidatesTokenCount,
          thoughtsTokenCount: thought,
          totalTokenCount: u.totalTokenCount,
        },
      };
      return { value, filter: value, providerFields: [text, ...parts.flatMap(p => "text" in p ? [p.text] : []), ...Object.values(value.usageMetadata)], text, stream: "data: " + JSON.stringify(value) + "\n\n", ticket };
    },
  };
}
