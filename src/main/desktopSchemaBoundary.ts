import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MESSAGE_TOOL_NAMES } from "./messageToolNames.js";
import { agentsOff, type MessageToolHost } from "./messages/agentTools.js";
import { sellerNames } from "./market/marketContacts.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { normalizeObjectSchema, safeParseAsync } from "@modelcontextprotocol/sdk/server/zod-compat.js";

// Also passed to McpServer. The receipt check below sees arguments before SDK validation.
export const MAX_TOOL_INPUT_ELEMENTS = 10_000;

export function exceedsToolInputLimit(args: Record<string, unknown>): boolean {
  const pending: object[] = [args];
  let count = 0;
  while (pending.length > 0) {
    const value = pending.pop() as Record<string, unknown>;
    if (Array.isArray(value) && value.length > MAX_TOOL_INPUT_ELEMENTS - count) return true;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (++count > MAX_TOOL_INPUT_ELEMENTS) return true;
      const child = value[key];
      if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  return false;
}

/** Install before registration. Keep SDK validation intact, but intercept proven
 * schema refusals before entering its handler. Never infer dispatch from text. */
export function installDesktopSchemaBoundary(server: McpServer, bindingValid: () => boolean = () => true,
    refusal?: (name: string, input: unknown) => string | undefined, messages?: MessageToolHost,
    acceptsCall?: (name: string, input: unknown) => boolean): void {
  const off = () => messages?.enabled?.() === false;
  const messageTool = (name: string) => MESSAGE_TOOL_NAMES.some(tool => name === tool);
  // A fast off/on cycle can land in either SDK validation or in a search
  // before the seller name lookup begins. Tie each request to its start.
  let revision = 0;
  const started = new WeakMap<AbortSignal, number>();
  if (messages?.onChange) {
    const unsubscribe = messages.onChange(() => { revision++; server.sendToolListChanged(); });
    const closed = server.server.onclose;
    server.server.onclose = () => { unsubscribe(); closed?.(); };
  }
  const registered = new Map<string, RegisteredTool>();
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, ...args: unknown[]) => {
    const callback = args.at(-1);
    const guarded = (...input: unknown[]) => {
      const extra = input.at(-1) as { signal?: AbortSignal; _meta?: Record<string, unknown> };
      // The SDK validates asynchronously before invoking this callback. A
      // transport can be revoked during that gap, so check at dispatch itself.
      const denied = messageTool(name) && (off() || (extra.signal && started.get(extra.signal) !== revision))
        ? agentsOff : refusal?.(name, input[0]);
      if (denied || extra.signal?.aborted || !bindingValid()) {
        const toolUseId = extra._meta?.["agenccode/toolUseId"];
        return { isError: true, content: [{ type: "text" as const, text: denied ?? "Desktop binding revoked before dispatch." }],
          ...(typeof toolUseId === "string" && toolUseId.length > 0 ? { _meta: {
            "agenc.desktopControl.effect": { version: 1, toolUseId, toolName: name,
              disposition: "confirmed_no_effect", evidence: "The Desktop request was cancelled before its handler dispatched." },
          } } : {}) };
      }
      return Reflect.apply(callback as (...values: unknown[]) => unknown, undefined, input);
    };
    const tool = Reflect.apply(register, server, [name, ...args.slice(0, -1), guarded]) as RegisteredTool;
    registered.set(name, tool);
    return tool;
  }) as typeof server.registerTool;
  const setHandler = server.server.setRequestHandler.bind(server.server);
  server.server.setRequestHandler = ((schema, handler) => {
    // A connected client can keep the same server across a settings change.
    if ((schema as unknown) === ListToolsRequestSchema && messages?.enabled) {
      return setHandler(ListToolsRequestSchema, async (request, extra) => {
        const list = await Reflect.apply(handler, undefined, [request, extra]) as {
          tools: { name: string; description?: string; inputSchema: { type: "object" } }[];
        };
        if (!off()) return list;
        return { ...list, tools: list.tools.filter(tool => !messageTool(tool.name)).map(tool =>
          tool.name === "market_find" ? { ...tool, description: tool.description?.replace(sellerNames.words, "") } : tool) };
      });
    }
    if ((schema as unknown) !== CallToolRequestSchema) return setHandler(schema, handler);
    return setHandler(CallToolRequestSchema, async (request, extra) => {
      // Stop an unexpected restricted call even if SDK validation would reject it.
      if (acceptsCall && !acceptsCall(request.params.name, request.params.arguments))
        return { isError: true, content: [{type:"text" as const, text:"This tool is unavailable in Messages."}] };
      const initial = revision;
      const message = messageTool(request.params.name);
      if (message) started.set(extra.signal, initial);
      if (message && off())
        return { isError: true, content: [{ type: "text" as const, text: agentsOff }] };
      const tool = registered.get(request.params.name);
      if (tool?.enabled && tool.inputSchema && !request.params.task) {
        const args = request.params.arguments ?? {};
        // Reject oversized input before the receipt check can enter Zod.
        const parsed = exceedsToolInputLimit(args)
          ? { success: false, error: "Too many tool input elements." }
          : await safeParseAsync(normalizeObjectSchema(tool.inputSchema) ?? tool.inputSchema, args);
        if (!parsed.success) {
          const toolUseId = request.params._meta?.["agenccode/toolUseId"];
          return {
            isError: true, content: [{ type: "text" as const, text: "Invalid tool arguments: " + String(parsed.error) }],
            ...(typeof toolUseId === "string" && toolUseId.length > 0 ? { _meta: {
              "agenc.desktopControl.effect": { version: 1, toolUseId, toolName: request.params.name,
                disposition: "confirmed_no_effect", evidence: "Input schema validation rejected this call before the Desktop handler was invoked." },
            } } : {}),
          };
        }
      }
      const result = await Reflect.apply(handler, undefined, [request, extra]);
      if (initial !== revision && (message || request.params.name === "market_find"))
        return { isError: true, content: [{ type: "text" as const, text: message ? agentsOff : "Messages settings changed. Search again." }] };
      return result;
    });
  }) as typeof server.server.setRequestHandler;
}
