import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { findOnPath, searchPathFolders } from "../shared/commandLaunch.js";
import type { SessionInfo } from "../shared/types.js";
import { initializeModels } from "./outsideAgents/chat/claudeEngine.js";
import { isRecord, safeCliName, type AgentProcess } from "./outsideAgents/chat/engine.js";
import { assertProjectAllowed, bubblewrapCommand, checkPlan, confinementAvailable, desktopFolders,
  outsideAgentEnv, seatbeltCommand } from "./outsideAgents/confinement.js";
import { walletKeys } from "./outsideAgents/walletKeys.js";
import { empty, restrictedArgs, restrictedEnv, restrictedReport } from "./outsideAgents/claudeMessages.js";
import { spawnPiped } from "./outsideAgents/pipedProcess.js";

type Environment = { env: NodeJS.ProcessEnv; userDataPath: string };
const isolation = "This computer cannot isolate Claude Code for a text-only reply.";
const tools = "Claude Code could not confirm a session without tools or external context.";
const called = "Claude Code tried to use a tool in a text-only reply.";
const choice = "Claude Code cannot confirm this chat's model and effort.";
const incomplete = "Claude Code did not finish a text-only reply.";
const cancelled = "The conversation was stopped.";
class IdleError extends Error {}

let toolFreeFailed = false;

export function idleAvailable(): boolean {
  try {
    return !toolFreeFailed && process.platform !== "win32" && confinementAvailable().ok;
  } catch { return false; }
}

// Whichever deadline fires first, the caller must not retry a timeout.
function stopped(signal: AbortSignal) {
  return signal.reason?.name === "TimeoutError" ? new DOMException("The reply timed out.", "TimeoutError") : new IdleError(cancelled);
}

// The normal chat events omit the CLI's actual tool list. Check the original stream instead.
// The only writes are initialize and one text message. Even a permission request ends the process.
function reply(child: AgentProcess, cwd: string, model: string, effort: string | undefined, prompt: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    let expected: string | undefined;
    let session: string | undefined;
    let sawText = false;
    let done = false;
    function finish(reason: string | null, text = "") {
      if (done) return;
      done = true;
      if (reason === tools) toolFreeFailed = true;
      signal.removeEventListener("abort", cancel);
      if (reason) reject(new IdleError(reason));
      else resolve(text);
    }
    const cancel = () => finish(cancelled);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    // An exit without an answer is inconclusive. The next launch must still pass every check.
    child.onExit(() => finish(incomplete));
    child.onLine(line => {
      if (done) return;
      let event: unknown;
      try { event = JSON.parse(line); } catch { return finish(incomplete); }
      if (!isRecord(event) || event.parent_tool_use_id != null) return finish(tools);
      if (event.type === "rate_limit_event" || (event.type === "system" && typeof event.subtype === "string" &&
        ["commands_changed", "status", "thinking_tokens", "ui_invalidate"].includes(event.subtype))) return;
      if (event.type === "control_response" && !expected) {
        const answer = event.response;
        if (!isRecord(answer) || answer.request_id !== "idle" || answer.subtype !== "success") return finish(tools);
        const catalog = answer.response;
        if (!isRecord(catalog) || !restrictedReport(catalog)) return finish(tools);
        const models = initializeModels(catalog);
        const row = models?.find(m => m.value === model) ?? models?.find(m => m.resolvedModel === model);
        if (!row || (effort && !row.efforts.includes(effort))) return finish(choice);
        expected = row.resolvedModel ?? model;
        child.write(JSON.stringify({ type: "user", parent_tool_use_id: null,
          message: { role: "user", content: [{ type: "text", text: prompt }] } }));
        return;
      }
      if (event.type === "system" && event.subtype === "init" && expected && !session) {
        if (event.model !== expected) return finish(choice);
        if (!restrictedReport(event, undefined, cwd)) return finish(tools);
        session = event.session_id as string;
        return;
      }
      if (!session || event.session_id !== session) return finish(tools);
      if (event.type === "assistant" && isRecord(event.message)) {
        if (event.message.model !== expected) return finish(choice);
        const content = event.message.content;
        if (!Array.isArray(content)) return finish(incomplete);
        for (const block of content) {
          if (!isRecord(block)) return finish(incomplete);
          if (block.type === "thinking" || block.type === "redacted_thinking") continue;
          // The report above shows a session without tools. Words from outside can still make a model write a
          // call. That ends this reply. It must not end the replies of every other conversation.
          if (block.type === "tool_use") return finish(called);
          if (block.type !== "text" || typeof block.text !== "string") return finish(tools);
          sawText ||= !!block.text.trim();
        }
        return;
      }
      if (event.type !== "result") return finish(tools);
      const server = isRecord(event.usage) ? event.usage.server_tool_use : undefined;
      if ((server !== undefined && (!isRecord(server) || Object.values(server).some(n => n !== 0))) ||
          (event.permission_denials !== undefined && !empty(event.permission_denials))) return finish(tools);
      if (!sawText || event.subtype !== "success" || event.is_error !== false || event.stop_reason !== "end_turn" ||
          event.num_turns !== 1 || typeof event.result !== "string" || event.result.length > 262144 ||
          !event.result.trim()) return finish(incomplete);
      finish(null, event.result.trim());
    });
    if (!done) child.write(JSON.stringify({ type: "control_request", request_id: "idle", request: { subtype: "initialize" } }));
  });
}

/** One turn only. The caller supplies the approved conversation text and owns its history. */
export async function idleEngine(info: SessionInfo, prompt: string, signal: AbortSignal, environment?: Environment): Promise<string> {
  if (signal.aborted) throw stopped(signal);
  // AgentToolPolicy.enabledTools.minItems = 1 in the pinned protocol. Even gitMessage's search is too much.
  if (!info.outsideAgent) throw new IdleError("This version of AgenC Core requires at least one enabled tool.");
  if (info.outsideAgent !== "claude-code") throw new IdleError("This agent cannot confirm a conversation without tools.");
  const chat = info.outsideChat;
  const model = safeCliName(chat?.pick?.model ?? (chat?.pickPending ? null : chat?.reportedModel ?? info.model));
  const effort = chat?.pick?.effort ?? (chat?.pickPending ? undefined : chat?.reportedEffort ?? info.reasoningEffort);
  if (!model || (effort !== undefined && !safeCliName(effort))) throw new IdleError(choice);
  if (typeof prompt !== "string" || !prompt.trim()) throw new IdleError("The message is empty.");
  if (!idleAvailable()) throw new IdleError(toolFreeFailed ? tools : isolation);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  let root: string | undefined;
  let child: AgentProcess | undefined;
  try {
    const { env, userDataPath } = environment ?? {
      env: (await import("./daemon/cli.js")).spawnPathEnv(), userDataPath: (await import("electron")).app.getPath("userData"),
    };
    if (!env.HOME || !isAbsolute(env.HOME) || !isAbsolute(userDataPath)) throw new IdleError(isolation);
    const home = await realpath(env.HOME);
    const PATH = searchPathFolders(env).filter(isAbsolute).join(":");
    const file = findOnPath("claude", { PATH });
    if (!file) throw new IdleError("Claude Code is missing from this computer's search path.");
    const temp = await realpath(tmpdir());
    root = await mkdtemp(join(temp, "agenc-oa-idle-"));
    const cwd = join(root, "empty");
    await mkdir(cwd, { mode: 0o700 });
    const plan = checkPlan({ home, userDataPath, walletSocketDir: join(temp, `agenc-desktop-wallet-${process.getuid!()}`),
      extraDenied: [...desktopFolders(dirname(userDataPath)),
        ...["projects", "history.jsonl", "plans", "file-history"].map(name => join(home, ".claude", name)),
        ...[env.AGENC_HOME, env.AGENC_MARKET_HOME].filter((p): p is string => !!p && isAbsolute(p))] }, "claude-code", cwd, env);
    assertProjectAllowed(plan);
    const args = restrictedArgs({ model, effort });
    const cmd = process.platform === "darwin"
      ? seatbeltCommand(plan, { file, args }, join(root, "agenc-outside-agent.sb"))
      : bubblewrapCommand(plan, { file, args });
    for (const item of cmd.files) await writeFile(join(root, item.name), item.content, { mode: 0o600, flag: "wx" });
    // The chat's own environment: its sign-in, gateway and proxy may stand there. What seals the session goes on top.
    const safe = restrictedEnv({ ...outsideAgentEnv(env, "claude-code"), HOME: home, PATH });
    safe.CLAUDE_CODE_MAX_TURNS = "1";
    for (const name of [...cmd.unset, ...walletKeys(safe)]) delete safe[name];
    limit.throwIfAborted();
    if (toolFreeFailed) throw new IdleError(tools);
    child = spawnPiped(cmd.file, cmd.args, { cwd, env: safe });
    return await reply(child, cwd, model, effort, prompt, limit);
  } catch (error) {
    if (limit.aborted) throw stopped(limit);
    throw error instanceof IdleError ? error : new IdleError(isolation);
  } finally {
    child?.kill("SIGKILL");
    if (root) await rm(root, { force: true, recursive: true }).catch(() => {});
  }
}
