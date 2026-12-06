import type { BuiltinAgentId, OutsideAgentId } from "../../shared/outsideAgents.js";
import { isCustomAgentId } from "../../shared/outsideAgents.js";
import { isRecord } from "./chat/engine.js";

/** Arguments for the installed CLI. Only the main process chooses the program. */
export interface TerminalLogin {
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

const commands: Partial<Record<BuiltinAgentId, readonly string[]>> = {
  "claude-code": ["auth", "login"],
  codex: ["login"],
  grok: ["login"],
  antigravity: ["acp", "--login"],
  gemini: [],
  opencode: ["auth", "login"],
  hermes: ["acp", "--setup"],
};

export function builtinLogin(id: OutsideAgentId): TerminalLogin | undefined {
  const args = isCustomAgentId(id) ? undefined : commands[id];
  return args && { args };
}

/** ACP terminal auth appends options to the registered invocation. Other method types use authenticate. */
export function acpTerminalLogin(methods: unknown): TerminalLogin | undefined {
  if (!Array.isArray(methods)) return undefined;
  for (const method of methods) {
    if (!isRecord(method) || method.type !== "terminal" || typeof method.id !== "string" || !method.id) continue;
    const args = method.args ?? [];
    const env = method.env ?? {};
    // The registered command can be a wrapper. Only simple argument words and ACP settings travel to it.
    if (!Array.isArray(args) || args.length > 32 || !args.every(arg => typeof arg === "string" && /^[a-zA-Z0-9_./=:-]{1,256}$/.test(arg))) continue;
    if (!isRecord(env) || !Object.entries(env).every(([key, value]) =>
      /^ACP_[A-Z0-9_]{1,64}$/.test(key) && typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value))) continue;
    return { args, ...(Object.keys(env).length ? { env: env as Record<string, string> } : {}) };
  }
  return undefined;
}
