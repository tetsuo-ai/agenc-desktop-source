import type { PlanWindow } from "../../../shared/chatUsage.js";
import { finiteCount, isRecord } from "./engine.js";

function resetTime(value: unknown): number | undefined {
  const seconds = finiteCount(value);
  return seconds !== undefined && seconds > 0 && seconds * 1000 <= 8.64e15 ? seconds * 1000 : undefined;
}

function windowOf(id: string, label: string, percent: unknown, reset: unknown): PlanWindow[] {
  const resetsAt = resetTime(reset);
  const used = finiteCount(percent);
  const usedPercent = used !== undefined && used <= 100 ? used : undefined;
  if (resetsAt === undefined && usedPercent === undefined) return [];
  return [{ id, label, ...(usedPercent !== undefined ? { usedPercent } : {}), ...(resetsAt !== undefined ? { resetsAt } : {}) }];
}

function durationLabel(minutes: unknown, fallback: string): string {
  const count = finiteCount(minutes);
  if (!count) return fallback;
  if (count % 1440 === 0) return `${count / 1440} day`;
  if (count % 60 === 0) return `${count / 60} hour`;
  return `${count} min`;
}

export function codexWindows(value: unknown, defaultId = "codex"): PlanWindow[] {
  if (!isRecord(value)) return [];
  const bucket = typeof value.limitId === "string" ? value.limitId : defaultId;
  const name = typeof value.limitName === "string" ? value.limitName : bucket === "codex" ? "" : bucket;
  const windows = (["primary", "secondary"] as const).flatMap(key => {
    const row = value[key];
    if (!isRecord(row)) return [];
    const label = [name, durationLabel(row.windowDurationMins, key)].filter(Boolean).join(" · ");
    return windowOf(`${bucket}/${key}`, label, row.usedPercent, row.resetsAt);
  });
  if (isRecord(value.individualLimit)) {
    const remaining = finiteCount(value.individualLimit.remainingPercent);
    windows.push(...windowOf(`${bucket}/individual`, [name, "Spend limit"].filter(Boolean).join(" · "),
      remaining === undefined || remaining > 100 ? undefined : 100 - remaining, value.individualLimit.resetsAt));
  }
  return windows;
}

/**
 * How many usage limit resets the account can use now, as Codex counts them
 * in `account/rateLimits/read` (`rateLimitResetCredits.availableCount`, codex-cli
 * 0.167.1). Zero when the answer does not say: a reset is offered only when Codex counts one.
 */
export function codexResetCredits(answer: Record<string, unknown>): number {
  const summary = answer.rateLimitResetCredits;
  const count = isRecord(summary) ? finiteCount(summary.availableCount) : undefined;
  return count === undefined ? 0 : Math.min(Math.floor(count), 999);
}

export function codexAccountWindows(answer: Record<string, unknown>): PlanWindow[] {
  if (isRecord(answer.rateLimitsByLimitId)) {
    return Object.entries(answer.rateLimitsByLimitId).flatMap(([id, value]) => codexWindows(value, id));
  }
  return codexWindows(answer.rateLimits);
}

export function claudeWindows(info: unknown): PlanWindow[] {
  if (!isRecord(info)) return [];
  const rows = new Map<string, PlanWindow>();
  function add(key: string, item: Record<string, unknown>): void {
    const utilization = finiteCount(item.utilization);
    const label = key.replace(/^five_hour/, "5 hour").replace(/^seven_day/, "7 day").replaceAll("_", " ");
    for (const row of windowOf(key, label, utilization === undefined ? undefined : utilization * 100, item.resetsAt)) {
      rows.set(key, { ...rows.get(key), ...row });
    }
  }
  if (typeof info.rateLimitType === "string") add(info.rateLimitType, info);
  if (isRecord(info.unifiedWindows)) {
    for (const [key, item] of Object.entries(info.unifiedWindows)) if (isRecord(item)) add(key, item);
  }
  return [...rows.values()];
}

export function hermesWindows(answer: unknown): PlanWindow[] {
  if (!isRecord(answer) || !Array.isArray(answer.windows) || typeof answer.provider !== "string") return [];
  const provider = answer.provider;
  return answer.windows.flatMap((row, index) => {
    if (!isRecord(row) || typeof row.label !== "string") return [];
    const reset = typeof row.resets_at === "string" ? Date.parse(row.resets_at) / 1000 : undefined;
    return windowOf(`${provider}/${index}`, `${provider} · ${row.label}`, row.used_percent, reset);
  });
}

export function antigravityWindows(answer: unknown): PlanWindow[] {
  if (!isRecord(answer) || answer.status !== "SUCCESS" || !isRecord(answer.command) || answer.command.name !== "usage") return [];
  const data = answer.command.data;
  if (!isRecord(data) || !Array.isArray(data.groups)) return [];
  return data.groups.flatMap(group => {
    if (!isRecord(group) || typeof group.name !== "string" || !Array.isArray(group.buckets)) return [];
    return group.buckets.flatMap(bucket => {
      if (!isRecord(bucket) || bucket.disabled === true || typeof bucket.id !== "string") return [];
      const remaining = finiteCount(bucket.remaining_fraction);
      const used = remaining !== undefined && remaining <= 1 ? (1 - remaining) * 100 : undefined;
      const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) / 1000 : undefined;
      const window = typeof bucket.window === "string" ? bucket.window : bucket.id;
      return windowOf(bucket.id, `${group.name} · ${window}`, used, reset);
    });
  });
}
