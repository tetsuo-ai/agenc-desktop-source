import { z } from "zod";
import type { SessionInfo } from "./types.js";

export interface RoutineOwnerRecord {
  readonly liveSessionId: string;
  readonly durableSessionId: string;
  readonly routineId: string;
  readonly runId: string;
  readonly session: SessionInfo;
}

/** Deliberately excludes credentials, grants, sandbox policy and arbitrary config. */
export const desktopSettingsPatchSchema = z.object({
  appTheme: z.enum(["system", "light", "dark"]).optional(),
  glassTheme: z.boolean().optional(),
  palette: z.enum(["aurora", "ocean", "sunset", "forest", "mono"]).optional(),
  uiFontSize: z.number().int().min(12).max(18).optional(),
  codeFontSize: z.number().int().min(10).max(18).optional(),
  codeWrap: z.boolean().optional(),
  codeLineNumbers: z.boolean().optional(),
  notifications: z.boolean().optional(),
  linkPreviews: z.boolean().optional(),
  quickStart: z.boolean().optional(),
  goalMaxCostUsd: z.number().min(0).max(1000).optional(),
  goalMaxHours: z.number().min(0).max(24).optional(),
}).strict();

const id = z.string().min(1).max(256);
export const desktopUiCommandSchema = z.discriminatedUnion("action", [
  // Main sends this only after Core proves a scheduled run. No model-facing
  // tool exposes this command.
  z.object({ action: z.literal("routine.owner"), owner: z.object({
    liveSessionId: id, durableSessionId: id, routineId: id, runId: id,
    session: z.object({ sessionId: id, cwd: z.string().min(1).max(4096), status: z.string(), objective: z.string().optional(), createdAt: z.string().optional(), agentId: id.optional() }).passthrough(),
  }).strict() }).strict(),
  // Only for the main process to bind a Messages review to the visible LLM chat.
  z.object({ action: z.literal("messages.active") }).strict(),
  z.object({ action: z.literal("state") }).strict(),
  z.object({ action: z.literal("routines.open") }).strict(),
  z.object({ action: z.literal("settings.update"), patch: desktopSettingsPatchSchema }).strict(),
  z.object({ action: z.literal("settings.open"), section: z.enum(["general", "appearance", "providers", "git", "connections", "whisper", "market"]).optional() }).strict(),
  z.object({ action: z.literal("session.open"), sessionId: id }).strict(),
  z.object({ action: z.literal("session.update"), sessionId: id, patch: z.object({
    title: z.string().trim().min(1).max(160).optional(),
    pinned: z.boolean().optional(), archived: z.boolean().optional(),
  }).strict() }).strict(),
  z.object({ action: z.literal("project.select"), cwd: z.string().min(1).max(4096) }).strict(),
]);
export type DesktopUiCommand = z.infer<typeof desktopUiCommandSchema>;
export type DesktopSettingsPatch = z.infer<typeof desktopSettingsPatchSchema>;
export interface DesktopUiRequest {
  readonly requestId: string;
  readonly callerSessionId: string;
  readonly command: DesktopUiCommand;
}
export interface DesktopUiResponse {
  readonly requestId: string;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
  readonly noEffect?: boolean;
}
export const desktopWindowCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("state") }).strict(),
  z.object({ action: z.enum(["maximize", "minimize", "restore", "close"]) }).strict(),
  z.object({ action: z.literal("fullscreen"), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("resize"), fraction: z.number().min(0.25).max(1),
    position: z.enum(["center", "left", "right"]).optional() }).strict(),
]);
export type DesktopWindowCommand = z.infer<typeof desktopWindowCommandSchema>;

/** Explicit renderer validation refusal before calling any state mutation port. */
export class DesktopUiPreDispatchError extends Error {}
