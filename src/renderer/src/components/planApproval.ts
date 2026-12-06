/**
 * ExitPlanMode asks the user to approve a plan, so the plan is the body of
 * the request. Core puts a snapshot of the plan file into the tool input as
 * `plan`, and that snapshot is the text it executes when the user approves.
 * It is the one source of truth here. Core also sends a copy as
 * `planContent`; the copy is only checked against it, never shown instead.
 */

import type { PendingPermission } from "../../../shared/types.js";

export interface PlanApproval {
  /** The plan Core executes on approval, exactly as written, or null. */
  readonly text: string | null;
  /** Where Core saved the plan, when it says. */
  readonly filePath: string | null;
  /** The request's copy of the plan disagrees with the plan it executes. */
  readonly conflict: boolean;
  /**
   * Approving means something: there is one plan to approve, and the sheet
   * shows all of it. A plan too long to show in full could hide a step
   * nobody saw, so it is never approvable here.
   */
  readonly approvable: boolean;
}

function field(record: unknown, key: string): unknown {
  return record !== null && typeof record === "object" && !Array.isArray(record)
    ? (record as Record<string, unknown>)[key]
    : undefined;
}

function firstText(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

export function planApprovalOf(
  permission: Pick<PendingPermission, "input" | "planContent" | "planFilePath">,
): PlanApproval {
  const text = firstText(field(permission.input, "plan"));
  const copy = firstText(permission.planContent);
  const conflict = copy !== null && copy !== text;
  const filePath = firstText(field(permission.input, "planFilePath"), permission.planFilePath);
  return {
    text,
    filePath: filePath === null ? null : filePath.trim(),
    conflict,
    approvable: text !== null && !conflict && planPreview(text).hidden === 0,
  };
}

/** The file name alone; the sheet keeps the full path for its tooltip. */
export function planFileName(filePath: string): string {
  return filePath.split(/[\\/]/).filter((part) => part.length > 0).at(-1) ?? filePath;
}

/**
 * Markdown rendering costs grow with the text (about 0.2 s per 40,000
 * characters, more for long unlabeled code blocks). A plan is normally a
 * few thousand characters; this keeps several times that fully formatted.
 */
export const PLAN_FORMATTED_LIMIT = 30_000;
/** Plain text past the formatted part is cheap, but not free. */
export const PLAN_SHOWN_LIMIT = 300_000;

export interface PlanPreview {
  /** Rendered as markdown. */
  readonly formatted: string;
  /** Rendered as plain text after the formatted part. */
  readonly plain: string;
  /** Characters past everything shown. */
  readonly hidden: number;
}

/** Where to end a part near `limit`: a paragraph break, a line break, or a
 *  whole character. */
function cutAt(text: string, limit: number): number {
  if (text.length <= limit) return text.length;
  const paragraph = text.lastIndexOf("\n\n", limit - 2);
  if (paragraph >= limit * 0.8) return paragraph + 2;
  const line = text.lastIndexOf("\n", limit - 1);
  if (line >= limit * 0.5) return line + 1;
  const last = text.charCodeAt(limit - 1);
  return last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit;
}

/** Split a plan into what the sheet formats, what it shows plainly, and
 *  how much it leaves out, so no plan can stall the renderer. */
export function planPreview(text: string): PlanPreview {
  const formattedEnd = cutAt(text, PLAN_FORMATTED_LIMIT);
  const shownEnd = Math.max(formattedEnd, cutAt(text, PLAN_SHOWN_LIMIT));
  return {
    formatted: text.slice(0, formattedEnd),
    plain: text.slice(formattedEnd, shownEnd),
    hidden: text.length - shownEnd,
  };
}
