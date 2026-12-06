import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile, realpath, lstat, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { connect } from "../src/vendor/agenc-sdk/socket.js";
import { ROUTINE_CONNECTION_CAPABILITIES, RoutineBridge, RoutineRejectedError, parseRoutineNotification } from "../src/main/daemon/routines.js";

const coreSource = process.env.AGENC_CORE_SOURCE;
it.skipIf(!coreSource)("roundtrips Desktop SDK routine CRUD, events, completion and cancellation through Core's real Unix dispatcher", async () => {
  const source = resolve(coreSource!);
  const root = await mkdtemp(join(tmpdir(), "agr-wire-"));
  await Promise.all(["home", "workspace"].map(name => mkdir(join(root, name), { mode: 0o700 })));
  await writeFile(join(root, "cookie"), randomUUID(), { mode: 0o600 });
  let stderr = "";
  const child = spawn(process.execPath, ["--import", join(source, "node_modules/tsx/dist/loader.mjs"),
    fileURLToPath(new URL("./fixtures/routines-core-daemon.mjs", import.meta.url))], {
    cwd: join(root, "workspace"),
    env: { PATH: process.env.PATH, HOME: root, AGENC_HOME: join(root, "home"),
      AGENC_CORE_SOURCE: source, AGENC_ROUTINES_TEST_ROOT: root,
      TSX_TSCONFIG_PATH: join(source, "runtime/tsconfig.json") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.on("data", data => { stderr += String(data); });
  let observer: Awaited<ReturnType<typeof connect>> | undefined;
  let bridge: RoutineBridge | undefined;
  try {
    await new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => reject(new Error(`Core fixture did not start: ${stderr}`)), 25_000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`Core fixture exited ${code}: ${stderr}`)); });
      child.stdout.on("data", data => { if (String(data).includes("ROUTINES_FIXTURE_READY")) { clearTimeout(timer); accept(); } });
    });
    const options = { socketPath: join(root, "daemon.sock"), cookiePath: join(root, "cookie"), autostart: false, requestTimeoutMs: 5_000 };
    observer = await connect({ ...options, clientName: "desktop-contract-observer", capabilities: { "routine.updated.v1": true } });
    const notifications: unknown[] = [];
    observer.onNotification(message => { const event = parseRoutineNotification(message); if (event) notifications.push(event); });
    // As the Desktop's own Routines connection does: the wider contract and the operator role.
    bridge = new RoutineBridge(() => connect({ ...options, clientName: "desktop-contract-routines", capabilities: { ...ROUTINE_CONNECTION_CAPABILITIES } }));
    expect(await bridge.capabilities()).toMatchObject({ version: 1, available: true, executionMode: "local" });
    await expect(bridge.get({ id: "missing-routine" })).rejects.toBeInstanceOf(RoutineRejectedError);
    const { routine } = await bridge.create({ name: "Wire review", instructions: "Only the test executor runs.", cwd: join(root, "workspace"), schedule: { kind: "manual" }, permissionMode: "plan" });
    expect(routine).toMatchObject({ permissionMode: "plan", enabled: true, notifyOnCompletion: true, nextRunAt: null });
    await vi.waitFor(() => expect(notifications).toContainEqual({ id: routine.id, reason: "created" }));
    // Core owns a routine's mode. The operator's Routines screen may pick any
    // mode a session could use; a request that names no authority keeps
    // default or plan; a session authority Core cannot read grants nothing.
    const wideFields = { name: "Operator bypass", instructions: "Only the test executor runs.", cwd: join(root, "workspace"), schedule: { kind: "manual" as const }, permissionMode: "bypassPermissions" as const };
    const { routine: wide } = await bridge.create({ ...wideFields, permissionAuthority: { kind: "operator" } });
    expect(wide).toMatchObject({ permissionMode: "bypassPermissions" });
    expect(wide).not.toHaveProperty("permissionAuthority");
    await expect(bridge.create(wideFields)).rejects.toBeInstanceOf(RoutineRejectedError);
    await expect(bridge.create({ ...wideFields, permissionMode: undefined, permissionAuthority: { kind: "session", sessionId: "no-such-chat" } }))
      .rejects.toBeInstanceOf(RoutineRejectedError);
    expect(await bridge.delete({ id: wide.id, expectedUpdatedAt: wide.updatedAt })).toEqual({ deleted: true });
    const { routine: edited } = await bridge.update({ id: routine.id, expectedUpdatedAt: routine.updatedAt, patch: { description: "Updated", enabled: false } });
    expect((await bridge.get({ id: routine.id })).routine).toEqual(edited);
    // A known project can be replaced after Main's approval but before the
    // bridge/Core resolve it. The exact preflight identity must survive IPC.
    const project = join(await realpath(root), "approved-project");
    await mkdir(project);
    const info = await lstat(project, { bigint: true });
    const expectedWorkspace = { cwd: project, dev: String(info.dev), ino: String(info.ino) };
    await rename(project, join(root, "original-project"));
    await symlink(await realpath(join(root, "workspace")), project);
    const beforeReplacement = await readFile(join(root, "home/routines/routines-v1.json"), "utf8");
    await expect(bridge.create({ name: "Do not create", instructions: "Do not execute.", cwd: project,
      schedule: { kind: "manual" }, expectedWorkspace })).rejects.toBeInstanceOf(RoutineRejectedError);
    await expect(bridge.update({ id: routine.id, expectedUpdatedAt: edited.updatedAt,
      patch: { cwd: project }, expectedWorkspace })).rejects.toBeInstanceOf(RoutineRejectedError);
    expect(await readFile(join(root, "home/routines/routines-v1.json"), "utf8")).toBe(beforeReplacement);
    expect((await bridge.get({ id: routine.id })).routine).toEqual(edited);
    await expect(bridge.update({ id: routine.id, expectedUpdatedAt: routine.updatedAt, patch: { enabled: true } })).rejects.toThrow("changed");
    await expect(bridge.update({ id: routine.id, expectedUpdatedAt: routine.updatedAt, patch: { enabled: true } })).rejects.toBeInstanceOf(RoutineRejectedError);
    const { run } = await bridge.run({ id: routine.id });
    await vi.waitFor(async () => expect((await bridge!.runs({ id: routine.id })).runs[0]).toMatchObject({ id: run.id, status: "running", sessionId: expect.any(String) }));
    child.stdin.write("finish\n");
    await vi.waitFor(async () => expect((await bridge!.get({ id: routine.id })).routine.lastRun?.status).toBe("completed"));
    const blocked = await bridge.run({ id: routine.id });
    await vi.waitFor(async () => expect((await bridge!.runs({ id: routine.id })).runs[0]).toMatchObject({ id: blocked.run.id, status: "running" }));
    child.stdin.write("fail\n");
    await vi.waitFor(async () => expect((await bridge!.get({ id: routine.id })).routine.lastRun).toMatchObject({
      id: blocked.run.id, status: "failed", error: "Core could not complete this run. Open its session for details.",
    }));
    await bridge.disconnect();
    expect((await bridge.get({ id: routine.id })).routine.lastRun?.status).toBe("failed");
    const second = await bridge.run({ id: routine.id });
    expect((await bridge.cancel({ id: routine.id, runId: second.run.id })).run.status).toBe("cancelled");
    expect((await bridge.runs({ id: routine.id })).runs.map(value => value.status)).toEqual(["cancelled", "failed", "completed"]);
    expect(notifications.some(value => (value as { reason: string }).reason === "run")).toBe(true);
    expect(JSON.stringify(notifications)).not.toContain("Only the test executor runs.");
    const disk = JSON.parse(await readFile(join(root, "home/routines/routines-v1.json"), "utf8"));
    expect(disk.entries[0].routine.id).toBe(routine.id);
    await bridge.disconnect();
    expect((await bridge.list()).routines[0].id).toBe(routine.id);
    expect(await bridge.delete({ id: routine.id, expectedUpdatedAt: edited.updatedAt })).toEqual({ deleted: true });
    expect(await bridge.list()).toEqual({ routines: [] });
    await vi.waitFor(() => expect(notifications).toContainEqual({ id: routine.id, reason: "deleted" }));
  } finally {
    await bridge?.disconnect(); await observer?.close();
    child.stdin.write("close\n");
    await new Promise<void>(accept => {
      if (child.exitCode !== null) { accept(); return; }
      const timer = setTimeout(() => { child.kill("SIGTERM"); accept(); }, 5_000);
      child.once("exit", () => { clearTimeout(timer); accept(); });
    });
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
