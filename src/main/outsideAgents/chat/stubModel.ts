/**
 * A local OpenAI-compatible model for live permission runs (agentPermissions.live.test.ts): no key, no network.
 * Chat completions, streamed or not. A request whose last user message says `WRITE_FILE <absolute path>` gets one
 * call of the agent's own write tool for that file; `RUN_COMMAND <absolute path>` one call of its bash tool that
 * creates that file. Once a tool result is in the conversation it answers in words, saying how the step ended.
 * Each tool's arguments follow the schema the agent sent (OpenCode's `filePath` and `description`, Pi's `path`).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Json = Record<string, unknown>;

export interface StubModel {
  readonly url: string;
  readonly requests: Json[];
  close(): Promise<void>;
}

function toolCall(body: Json): { name: string; args: Json } | null {
  const messages = Array.isArray(body.messages) ? body.messages as Json[] : [];
  const last = messages.at(-1);
  if (last === undefined || last.role !== "user") return null;
  const text = typeof last.content === "string" ? last.content
    : Array.isArray(last.content) ? (last.content as Json[]).map(part => typeof part.text === "string" ? part.text : "").join("\n") : "";
  const tools = Array.isArray(body.tools) ? body.tools as { function?: { name?: string; parameters?: { properties?: Json } } }[] : [];
  const find = (name: string) => tools.find(tool => tool.function?.name === name)?.function;
  // The last marker: a chat moved from another agent sends the earlier messages first, in the same text.
  const lastMatch = (pattern: RegExp) => [...text.matchAll(pattern)].at(-1) ?? null;
  const write = lastMatch(/WRITE_FILE ([^\s"\\]+)/g);
  const run = lastMatch(/RUN_COMMAND ([^\s"\\]+)/g);
  if (write !== null && run !== null) return (write.index ?? 0) > (run.index ?? 0) ? writeCall(write[1]!) : runCall(run[1]!);
  if (write !== null) return writeCall(write[1]!);
  if (run !== null) return runCall(run[1]!);
  return null;

  function writeCall(path: string) {
    const tool = find("write");
    if (!tool) return null;
    const props = tool.parameters?.properties ?? {};
    return { name: "write", args: { [("filePath" in props) ? "filePath" : "path"]: path, content: "written by the stub\n" } };
  }
  function runCall(path: string) {
    const tool = find("bash");
    if (!tool) return null;
    const props = tool.parameters?.properties ?? {};
    return { name: "bash", args: { command: `touch ${path}`, ...("description" in props ? { description: "Create a file" } : {}) } };
  }
}

function reply(body: Json): string {
  const messages = Array.isArray(body.messages) ? body.messages as Json[] : [];
  const last = messages.at(-1);
  if (last?.role === "tool") {
    const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
    return `STEP ENDED: ${content.replace(/\s+/g, " ").slice(0, 160)}`;
  }
  return "OK";
}

export async function startStubModel(): Promise<StubModel> {
  const requests: Json[] = [];
  let seq = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += String(chunk); });
    req.on("end", () => {
      if (req.method === "GET" && req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "stub-1", object: "model" }] }));
        return;
      }
      let body: Json = {};
      try { body = JSON.parse(raw) as Json; } catch { /* empty */ }
      requests.push(body);
      seq += 1;
      const id = `chatcmpl-${seq}`;
      const call = toolCall(body);
      const text = call === null ? reply(body) : null;
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
      const base = { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "stub-1" };
      if (body.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id, object: "chat.completion", created: base.created, model: "stub-1", usage,
          choices: [{ index: 0, finish_reason: call ? "tool_calls" : "stop", message: { role: "assistant", content: text,
            ...(call ? { tool_calls: [{ id: `call_${seq}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : {}) } }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const send = (chunk: Json) => res.write(`data: ${JSON.stringify({ ...base, ...chunk })}\n\n`);
      if (call !== null) {
        send({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${seq}`, type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: null }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        send({ choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] });
        send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      send({ choices: [], usage });
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests,
    close: () => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}
