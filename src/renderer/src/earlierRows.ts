/**
 * The rows a compaction took out of Core's transcript (the chat look). The
 * projection keeps them above the compaction line (EarlierRows in
 * sessionProjection.ts); the main process keeps a copy so a chat opened again
 * shows them too. What comes back from disk is checked here, field by field:
 * a damaged record never reaches the reducers and never keeps a chat from
 * opening.
 */
import type { TranscriptItem } from "./sessionProjection.js";
import { displayAttachmentsFrom } from "../../shared/displayAttachments.js";
import { validMetrics } from "./turnMarks.js";

/**
 * A row as it stays above the line. Core no longer holds its message, so the
 * person's message keeps no checkpoint identity: a restore there could not take
 * the conversation back.
 */
export function earlierRow(item: TranscriptItem): TranscriptItem {
  if (item.kind !== "user" || item.clientMessageId === undefined) return item;
  const { clientMessageId: _unreachable, ...kept } = item;
  return kept;
}

/** More rows than any chat a person scrolls back through; the main process bounds the bytes. */
const MAX_ROWS = 20_000;
const MAX_ID = 1_024;
const MAX_TEXT = 4 * 1024 * 1024;

type Fields = Record<string, unknown>;

class Damaged extends Error {}

function record(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Damaged();
  return value as Fields;
}

function text(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== "string" || value.length > max) throw new Damaged();
  return value;
}

function id(value: unknown): string {
  const checked = text(value, MAX_ID);
  if (checked.length === 0) throw new Damaged();
  return checked;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Damaged();
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Damaged();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) throw new Damaged();
  return value as T;
}

function paths(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 1_000) throw new Damaged();
  return value.map((path) => text(path, 8_192));
}

/** An optional field: absent stays absent; present must read as `read` says. */
function optional<T>(fields: Fields, key: string, read: (value: unknown) => T): Record<string, T> {
  return fields[key] === undefined ? {} : { [key]: read(fields[key]) };
}

function usage(value: unknown): Fields {
  const fields = record(value);
  return {
    inputTokens: count(fields.inputTokens),
    outputTokens: count(fields.outputTokens),
    totalTokens: count(fields.totalTokens),
    costUsd: count(fields.costUsd),
    ...optional(fields, "costKnown", flag),
    ...optional(fields, "costEstimated", flag),
    ...optional(fields, "planCalls", count),
  };
}

function agent(value: unknown): Fields {
  const fields = record(value);
  const words = ["threadId", "status", "nickname", "roleName", "prompt", "provider", "model", "terminalReason", "result"];
  const numbers = ["toolUses", "tokens", "startedAt", "finishedAt"];
  return {
    ...Object.assign({}, ...words.map((key) => optional(fields, key, (v) => text(v)))),
    ...Object.assign({}, ...numbers.map((key) => optional(fields, key, count))),
    ...optional(fields, "consentOutcome", (v) => oneOf(v, ["consent_denied", "consent_unavailable"] as const)),
  };
}

function row(value: unknown): TranscriptItem {
  const fields = record(value);
  const base = { id: id(fields.id) };
  const identity = { ...optional(fields, "turnId", id), ...optional(fields, "operationId", id) };
  switch (fields.kind) {
    case "user":
      return {
        kind: "user", ...base, text: text(fields.text),
        ...optional(fields, "imageAttachments", paths),
        ...optional(fields, "textAttachments", paths),
        ...optional(fields, "delivery", (v) => oneOf(v, ["committed", "submitting", "failed"] as const)),
        ...optional(fields, "operationId", id),
        ...optional(fields, "failure", (v) => text(v)),
      };
    case "assistant":
      return {
        kind: "assistant", ...base, text: text(fields.text),
        ...optional(fields, "messageId", id), ...optional(fields, "turnId", id),
        ...optional(fields, "goalApply", (v) => {
          const apply = record(v);
          return { runId: id(apply.runId), cwd: text(apply.cwd, 8_192), commit: apply.commit === null ? null : text(apply.commit, 256) };
        }),
      };
    case "tool": {
      const attachments = fields.displayAttachments === undefined ? undefined : displayAttachmentsFrom(fields.displayAttachments);
      if (attachments !== undefined && (!Array.isArray(fields.displayAttachments) || attachments.length !== fields.displayAttachments.length)) {
        throw new Damaged();
      }
      return {
        kind: "tool", ...base, ...identity, requestId: id(fields.requestId), toolName: text(fields.toolName, MAX_ID),
        state: oneOf(fields.state, ["running", "done"] as const),
        ...(fields.input !== undefined ? { input: fields.input } : {}),
        ...optional(fields, "settled", flag), ...optional(fields, "acceptedAnswer", flag),
        ...optional(fields, "exitCode", (v) => { if (typeof v !== "number" || !Number.isInteger(v)) throw new Damaged(); return v; }),
        ...optional(fields, "output", (v) => text(v)),
        ...optional(fields, "pictures", paths),
        ...(attachments !== undefined ? { displayAttachments: attachments } : {}),
        ...optional(fields, "completionEventId", id),
        ...optional(fields, "isError", flag), ...optional(fields, "approvalDenied", flag),
        ...optional(fields, "approvalDeniedStage", (v) => oneOf(v, ["before_execution", "sandbox_escalation"] as const)),
        ...optional(fields, "actionName", (v) => text(v, MAX_ID)),
        ...optional(fields, "agent", agent),
      } as TranscriptItem;
    }
    case "media":
      return {
        kind: "media", ...base, paths: paths(fields.paths),
        ...optional(fields, "origin", (v) => oneOf(v, ["made", "opened"] as const)),
      };
    case "status":
      return { kind: "status", ...base, text: text(fields.text) };
    case "error":
      return {
        kind: "error", ...base, ...identity, text: text(fields.text),
        ...optional(fields, "abortReason", (v) => oneOf(v, ["process_killed", "daemon_shutdown"] as const)),
        ...optional(fields, "transportInterrupted", (v) => { if (v !== true) throw new Damaged(); return true as const; }),
        ...optional(fields, "continued", flag),
        ...optional(fields, "failureCode", (v) => text(v, 64)),
      };
    case "turn-result":
      return {
        kind: "turn-result", ...base, ...identity, ok: flag(fields.ok), text: text(fields.text, MAX_ID),
        ...optional(fields, "failureDetailShown", flag),
        ...optional(fields, "stopReason", (v) => oneOf(v, ["completed", "errored", "stopped"] as const)),
        ...optional(fields, "usage", usage),
        ...optional(fields, "durationMs", count),
        ...optional(fields, "timeline", (v) => {
          const metrics = record(v);
          if (!validMetrics(metrics as never)) throw new Damaged();
          return metrics;
        }),
      } as TranscriptItem;
    default:
      throw new Damaged();
  }
}

/** The rows of a kept record, or null when any of it does not read as a row: the chat then shows what Core holds. */
export function earlierRowsFrom(value: unknown): readonly TranscriptItem[] | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  try {
    return value.map(row);
  } catch (error) {
    if (error instanceof Damaged) return null;
    throw error;
  }
}
