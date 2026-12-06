import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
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
export function installDesktopSchemaBoundary(server: McpServer, bindingValid: () => boolean = () => true): void {
  const registered = new Map<string, RegisteredTool>();
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, ...args: unknown[]) => {
    const callback = args.at(-1);
    const guarded = (...input: unknown[]) => {
      const extra = input.at(-1) as { signal?: AbortSignal; _meta?: Record<string, unknown> };
      // The SDK validates asynchronously before invoking this callback. A
      // transport can be revoked during that gap, so check at dispatch itself.
      if (extra.signal?.aborted || !bindingValid()) {
        const toolUseId = extra._meta?.["agenccode/toolUseId"];
        return { isError: true, content: [{ type: "text" as const, text: "Desktop binding revoked before dispatch." }],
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
    if ((schema as unknown) !== CallToolRequestSchema) return setHandler(schema, handler);
    return setHandler(CallToolRequestSchema, async (request, extra) => {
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
      return Reflect.apply(handler, undefined, [request, extra]);
    });
  }) as typeof server.server.setRequestHandler;
}
