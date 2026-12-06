import { toolDeniedPhrase } from "../../shared/toolNames.js";
import { approvalPath } from "./components/approvalPath.js";
import { extractPatchInput, parseApplyPatch } from "./components/DiffView.js";
import type { ToolItem } from "./sessionProjection.js";

/**
 * One line naming what a tool call would do: its command, else the path,
 * URL or query it targets. Command chains stay intact; callers clip them.
 */
export function summarizeToolInput(input: unknown): string | null {
  if (input === null || typeof input !== "object") {
    return typeof input === "string" && input.length > 0
      ? singleLine(input)
      : null;
  }
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd"]) {
    const command = record[key];
    if (typeof command === "string" && command.trim().length > 0) {
      return singleLine(command);
    }
  }
  for (const key of ["file_path", "path", "url", "pattern", "query"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return singleLine(value);
  }
  return null;
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/**
 * The transcript line for a call the user denied on its permission card.
 * A denial is the user's own decision, so it is stated, never shown as an
 * error: "You denied: Write to /path".
 */
export function deniedActionText(
  item: Pick<ToolItem, "toolName" | "input" | "approvalDeniedStage" | "actionName">,
): string {
  const toolName = item.toolName.trim() || "a tool call";
  const input = item.input;
  const record =
    input !== null && typeof input === "object"
      ? (input as Record<string, unknown>)
      : undefined;
  const summary = summarizeToolInput(input);
  // The action in words where its tool name is an id: "You denied: Run a command: ls".
  const action = item.actionName?.trim();
  if (action) return summary === null ? `You denied: ${action}` : `You denied: ${action}: ${summary}`;
  // The call already ran once inside the sandbox; only the unsandboxed
  // retry was denied, so the line must not suggest it never ran.
  if (item.approvalDeniedStage === "sandbox_escalation") {
    return summary === null
      ? `You denied running ${toolName} again without the sandbox`
      : `You denied running ${toolName} again without the sandbox: ${summary}`;
  }
  if (summary === null) return `You denied: ${toolName}`;
  const isCommand =
    record !== undefined &&
    ["command", "cmd"].some(
      (key) => typeof record[key] === "string" && (record[key] as string).trim().length > 0,
    );
  if (isCommand) return `You denied: ${toolName}: ${summary}`;
  if (WRITE_TOOLS.has(toolName)) return `You denied: ${toolName} to ${summary}`;
  return `You denied: ${toolName} ${summary}`;
}

/**
 * The same line in the chat look (timeline switch): the action in words,
 * never a tool's id. "You denied editing src/math.js", "You denied running
 * npm test", "You denied writing a file".
 */
export function deniedActionWords(
  item: Pick<ToolItem, "toolName" | "input" | "approvalDeniedStage">,
  cwd?: string,
): string {
  const action = toolDeniedPhrase(item.toolName, deniedTarget(item.input, cwd));
  return item.approvalDeniedStage === "sandbox_escalation"
    ? `You denied ${action} again without the sandbox`
    : `You denied ${action}`;
}

/** What the call would have acted on: its command, its file or a patch's files, else its address or search. */
function deniedTarget(input: unknown, cwd: string | undefined): string | undefined {
  const record = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const text = (key: string): string | undefined => {
    const value = record[key];
    return typeof value === "string" && value.trim().length > 0 ? singleLine(value) : undefined;
  };
  const command = text("command") ?? text("cmd");
  if (command !== undefined) return command;
  const path = text("file_path") ?? text("path") ?? text("filename");
  if (path !== undefined) return approvalPath(path, cwd);
  const patch = extractPatchInput(input);
  const files = patch === null ? null : parseApplyPatch(patch);
  if (files !== null && files.length > 1) return `${files.length} files`;
  const file = files?.[0];
  if (file !== undefined) return approvalPath(file.movedTo ?? file.path, cwd);
  return text("url") ?? text("pattern") ?? text("query");
}
