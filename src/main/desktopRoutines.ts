/** Session-owned tools over the same dedicated routines bridge used by the UI. */
import { realpath, lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { routineInputSchemas, validToolCallId } from "./daemon/routines.js";
import type {
  Routine, RoutineCapabilities, RoutineCreateParams, RoutineUpdateParams, RoutineDeleteParams,
  RoutineIdParams, RoutineRunParams, RoutineRunsParams, RoutineCancelParams, RoutineResult, RoutineRunResult,
  RoutineListResult, RoutineRunsResult, RoutineDeleteResult, RoutineWorkspaceExpectation,
} from "../shared/routines.js";

/** These failures prove that this command never dispatched a mutating routine RPC. */
export class DesktopRoutinePreDispatchError extends Error {
  constructor(message: string) { super(message); this.name = "DesktopRoutinePreDispatchError"; }
}

export const desktopRoutineInputSchemas = {
  list: z.object({}).strict(),
  get: routineInputSchemas.id,
  create: routineInputSchemas.create.extend({
    cwd: routineInputSchemas.create.shape.cwd.optional(),
    // No default: a routine gets the mode of the chat that creates it, which
    // Core reads from that chat's own live session. A model may ask for a
    // narrower one; Core refuses a wider one. The request never carries the
    // authority itself (the schema is strict), main adds it below.
    permissionMode: routineInputSchemas.create.shape.permissionMode,
  }),
  update: routineInputSchemas.update.extend({
    expectedUpdatedAt: routineInputSchemas.update.shape.expectedUpdatedAt.unwrap(),
    patch: routineInputSchemas.update.shape.patch.refine(value => Object.values(value).some(entry => entry !== undefined)),
  }),
  delete: routineInputSchemas.delete.extend({ expectedUpdatedAt: routineInputSchemas.delete.shape.expectedUpdatedAt.unwrap() }),
  run: routineInputSchemas.id,
  runs: routineInputSchemas.runs,
  cancel: routineInputSchemas.cancel.extend({ runId: routineInputSchemas.cancel.shape.runId.unwrap() }),
} as const;

export const desktopRoutineCommandSchema = z.discriminatedUnion("action", [
  desktopRoutineInputSchemas.list.extend({ action: z.literal("list") }),
  desktopRoutineInputSchemas.get.extend({ action: z.literal("get") }),
  desktopRoutineInputSchemas.create.extend({ action: z.literal("create") }),
  desktopRoutineInputSchemas.update.extend({ action: z.literal("update") }),
  desktopRoutineInputSchemas.delete.extend({ action: z.literal("delete") }),
  desktopRoutineInputSchemas.run.extend({ action: z.literal("run") }),
  desktopRoutineInputSchemas.runs.extend({ action: z.literal("runs") }),
  desktopRoutineInputSchemas.cancel.extend({ action: z.literal("cancel") }),
]);
export type DesktopRoutineCommand = z.infer<typeof desktopRoutineCommandSchema>;

/** Optional callback is rechecked by the bridge immediately before its RPC send. */
export interface RoutinesPort {
  routineCapabilities(beforeDispatch?: () => void): Promise<RoutineCapabilities>;
  routineList(beforeDispatch?: () => void): Promise<RoutineListResult>;
  routineGet(input: RoutineIdParams, beforeDispatch?: () => void): Promise<RoutineResult>;
  routineCreate(input: RoutineCreateParams, beforeDispatch?: () => void): Promise<RoutineResult>;
  routineUpdate(input: RoutineUpdateParams, beforeDispatch?: () => void): Promise<RoutineResult>;
  routineDelete(input: RoutineDeleteParams, beforeDispatch?: () => void): Promise<RoutineDeleteResult>;
  routineRun(input: RoutineRunParams, beforeDispatch?: () => void): Promise<RoutineRunResult>;
  routineRuns(input: RoutineRunsParams, beforeDispatch?: () => void): Promise<RoutineRunsResult>;
  routineCancel(input: RoutineCancelParams, beforeDispatch?: () => void): Promise<RoutineRunResult>;
}

export interface DesktopRoutineAccess {
  readonly cwd: string;
  /**
   * The chat session this Desktop tool binding belongs to (the owner of the
   * private MCP transport), never the session the UI shows. Core reads its
   * current permission mode to bound what a routine may carry.
   */
  readonly sessionId: string;
  /** MCP request metadata from Core, never a model input field. */
  readonly toolCallId?: string;
  /** Fresh, acknowledged renderer authorization for this caller, not just focus. */
  authorize(): Promise<readonly string[]>;
  /** Must reject a disposed/replaced window or an expired caller binding. */
  assertCurrent(): void;
}

function summary(routine: Routine) {
  return { id: routine.id, name: routine.name, cwd: routine.cwd, schedule: routine.schedule,
    provider: routine.provider, model: routine.model, permissionMode: routine.permissionMode,
    enabled: routine.enabled, notifyOnCompletion: routine.notifyOnCompletion, updatedAt: routine.updatedAt,
    nextRunAt: routine.nextRunAt, lastRun: routine.lastRun };
}

async function existingDirectory(path: string): Promise<RoutineWorkspaceExpectation> {
  try {
    if (!isAbsolute(path) || path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)) throw new Error();
    const canonical = await realpath(path);
    const info = await lstat(canonical, { bigint: true });
    if (!info.isDirectory()) throw new Error();
    return { cwd: canonical, dev: String(info.dev), ino: String(info.ino) };
  } catch {
    throw new DesktopRoutinePreDispatchError("Choose an existing Desktop project folder.");
  }
}

async function approvedWorkspace(cwd: string, ownerCwd: string, projects: readonly string[]): Promise<RoutineWorkspaceExpectation> {
  const canonical = await existingDirectory(cwd);
  // Compare exact canonical roots, not a prefix: a known project does not grant
  // arbitrary sibling/subdirectory targets or a symlink out of that project.
  for (const allowed of new Set([ownerCwd, ...projects])) {
    try {
      const project = await existingDirectory(allowed);
      if (project.cwd === canonical.cwd && project.dev === canonical.dev && project.ino === canonical.ino) return canonical;
    }
    catch { /* A stale saved project does not authorize any replacement path. */ }
  }
  throw new DesktopRoutinePreDispatchError("Choose this session's workspace or a project returned by desktop_state.");
}

export class DesktopRoutines {
  #mutations: Promise<unknown> = Promise.resolve();
  constructor(private readonly port: RoutinesPort) {}

  execute(input: unknown, access: DesktopRoutineAccess, signal?: AbortSignal): Promise<unknown> {
    const parsed = desktopRoutineCommandSchema.safeParse(input);
    if (!parsed.success) return Promise.reject(new DesktopRoutinePreDispatchError("Invalid routine request. Check the fields and try again."));
    // Parsing clones the input before it enters the queue.
    const command = parsed.data;
    if ((command.action === "create" || command.action === "update") &&
      !validToolCallId(access.toolCallId)) {
      return Promise.reject(new DesktopRoutinePreDispatchError("A chat can create or update a Routine only from an identified tool call. The tool call id is missing."));
    }
    const run = () => this.#execute(command, access, signal);
    if (["list", "get", "runs"].includes(command.action)) return run();
    const pending = this.#mutations.catch(() => {}).then(run);
    this.#mutations = pending;
    return pending;
  }

  async #execute(command: DesktopRoutineCommand, access: DesktopRoutineAccess, signal?: AbortSignal): Promise<unknown> {
    const beforeDispatch = () => {
      if (signal?.aborted) throw new DesktopRoutinePreDispatchError("Routine operation cancelled before dispatch.");
      access.assertCurrent();
    };
    beforeDispatch();
    const readBeforeMutation = async <T>(read: () => Promise<T>): Promise<T> => {
      try { return await read(); }
      catch (error) { throw new DesktopRoutinePreDispatchError(`Routine mutation was not dispatched: ${error instanceof Error ? error.message : String(error)}`); }
    };
    const projects = await readBeforeMutation(() => access.authorize());
    beforeDispatch();
    switch (command.action) {
      case "list": {
        const result = await this.port.routineList(beforeDispatch);
        beforeDispatch();
        const capabilities = await this.port.routineCapabilities(beforeDispatch);
        return { routines: result.routines.map(summary), capabilities };
      }
      case "get": return this.port.routineGet({ id: command.id }, beforeDispatch);
      case "runs": return this.port.routineRuns({ id: command.id, limit: command.limit }, beforeDispatch);
      case "create": {
        const { action: _action, ...input } = command;
        const expectedWorkspace = await approvedWorkspace(input.cwd ?? access.cwd, access.cwd, projects);
        beforeDispatch();
        return this.port.routineCreate({ ...input, cwd: expectedWorkspace.cwd, expectedWorkspace,
          permissionAuthority: { kind: "session", sessionId: access.sessionId, toolCallId: access.toolCallId! } }, beforeDispatch);
      }
      case "update": {
        const current = await readBeforeMutation(() => this.port.routineGet({ id: command.id }, beforeDispatch));
        beforeDispatch();
        this.#revision(current.routine, command.expectedUpdatedAt);
        const expectedWorkspace = await approvedWorkspace(command.patch.cwd ?? current.routine.cwd, access.cwd, projects);
        beforeDispatch();
        return this.port.routineUpdate({ id: command.id, expectedUpdatedAt: command.expectedUpdatedAt,
          patch: { ...command.patch, ...(command.patch.cwd === undefined ? {} : { cwd: expectedWorkspace.cwd }) },
          ...(command.patch.cwd === undefined ? {} : { expectedWorkspace }),
          permissionAuthority: { kind: "session", sessionId: access.sessionId, toolCallId: access.toolCallId! } }, beforeDispatch);
      }
      case "delete": {
        const current = await readBeforeMutation(() => this.port.routineGet({ id: command.id }, beforeDispatch));
        beforeDispatch();
        this.#revision(current.routine, command.expectedUpdatedAt);
        return this.port.routineDelete({ id: command.id, expectedUpdatedAt: command.expectedUpdatedAt }, beforeDispatch);
      }
      case "run": {
        const current = await readBeforeMutation(() => this.port.routineGet({ id: command.id }, beforeDispatch));
        beforeDispatch();
        await approvedWorkspace(current.routine.cwd, access.cwd, projects);
        beforeDispatch();
        return this.port.routineRun({ id: command.id, expectedUpdatedAt: current.routine.updatedAt }, beforeDispatch);
      }
      case "cancel":
        return this.port.routineCancel({ id: command.id, runId: command.runId }, beforeDispatch);
    }
  }

  #revision(routine: Routine, expected: string): void {
    if (routine.updatedAt !== expected) throw new DesktopRoutinePreDispatchError("This routine changed. Refresh it before saving again.");
  }
}
