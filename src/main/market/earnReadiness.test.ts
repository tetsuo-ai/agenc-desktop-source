/**
 * The check the wallet runs before it claims a paid job (agenc-protocol
 * #359). A sandboxed job program without one takes no job, so both ways this
 * app runs a job carry one: the job room's own self-test, or, without a room,
 * a look at Core and the jobs' folder. Nothing from a job is ever in it, and
 * it only passes when the job could really run.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { findOnPath } from "../../shared/commandLaunch.js";
import {
  ABANDONED_CHECK_MS,
  EARN_READINESS_TIMEOUT_MS,
  NO_ROOM_READY_SCRIPT,
  earnReadiness,
  reclaimAbandonedChecks,
  type EarnReadiness,
} from "./earnReadiness.js";
import { coreEarnExecutor, earnExecutorFor, jobRoomAvailability } from "./marketBoot.js";
import { paidRoomScope, ROOM_AGENT_ONLY } from "./paidAgent.js";
import { managedSettingsProblem } from "./jobRoom/managedSettings.js";
import { readyRoomHost, RoomUnavailable } from "./jobRoom/room.js";
import { VFKIT_FILE } from "./jobRoom/vz.js";
import { recordRoomProgram } from "./roomProgramRecord.fixture.js";
import { cleanFailureLine, keepRoomCheckResult, readRoomCheckFailure, ROOM_CHECKS } from "./jobFailure.js";
import { roomCheckWords } from "./roomCheckWords.js";

vi.mock("electron", () => ({ app: {}, net: {}, Notification: class {}, safeStorage: {} }));

const node = findOnPath("node", process.env);
const protocolDir = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "agenc-protocol"));
const workerEntry = join(protocolDir, "packages", "agenc-worker", "dist", "index.js");

/**
 * What the wallet's start-up line may carry as `earn.executor.readiness`, as
 * its CLI checks it (`earnOptions` in agenc-wallet's cli.ts): anything else
 * and the wallet does not start at all.
 */
function walletAccepts(readiness: unknown): boolean {
  if (readiness === undefined) return true;
  if (readiness === null || typeof readiness !== "object") return false;
  const { argv, timeoutMs } = readiness as { argv?: unknown; timeoutMs?: unknown };
  if (!Array.isArray(argv) || argv.length === 0) return false;
  if (argv.some((part) => typeof part !== "string" || part.includes("{prompt}"))) return false;
  return timeoutMs === undefined || (Number.isSafeInteger(timeoutMs) && (timeoutMs as number) > 0 && (timeoutMs as number) <= 120_000);
}

/** Run a check as the wallet runs it: exactly its argv, no shell, a throwaway folder as its folder and home. */
function runAsWallet(readiness: EarnReadiness, allowed: readonly string[] = []) {
  const scratch = mkdtempSync(join(tmpdir(), "agenc-ready-run-"));
  const env: NodeJS.ProcessEnv = { HOME: scratch, TMPDIR: scratch, PATH: process.env.PATH ?? "/usr/bin:/bin" };
  for (const name of allowed) if (process.env[name] !== undefined) env[name] = process.env[name];
  const [command, ...args] = readiness.argv;
  return spawnSync(command!, args, { cwd: scratch, env, encoding: "utf8", timeout: readiness.timeoutMs, shell: false });
}

/** A stand-in for Core's program: a file this user may run. */
function standInCore(base: string): string {
  const core = join(base, "agenc");
  writeFileSync(core, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return core;
}

function buildRoomProgram(base: string): string {
  const program = join(base, "job-room.mjs");
  const built = spawnSync(node!, [resolve(__dirname, "../../../scripts/build-job-room.mjs"), "--out", program], { encoding: "utf8" });
  expect(built.status, built.stderr).toBe(0);
  return program;
}

describe("the check before a paid job is claimed", () => {
  const room = { program: "/opt/agenc/job-room.mjs", assetsDir: "/opt/agenc/job-room" };

  it("is the job room's own self-test where jobs run in one, with nothing from a job in it", () => {
    const readiness = earnReadiness({ node: "/opt/node/bin/node", roomsDir: "/profile/market-jobs", room, agencCommand: "/opt/agenc/bin/agenc" });
    expect(readiness).toEqual({
      // The same test a job runs before it starts, in the folder jobs use.
      argv: ["/opt/node/bin/node", room.program, "self-test", room.assetsDir, "/profile/market-jobs", "/opt/agenc/bin/agenc"],
      // Long enough for a cold first boot: the most the wallet allows.
      timeoutMs: 120_000,
    });
    expect(EARN_READINESS_TIMEOUT_MS).toBe(120_000);
    expect(walletAccepts(readiness)).toBe(true);
  });

  it("looks at Core and the jobs' folder where jobs run without a room", () => {
    const readiness = earnReadiness({ node: "/opt/node/bin/node", roomsDir: "/profile/market-jobs", room: null, agencCommand: "/opt/agenc/bin/agenc" });
    expect(readiness?.argv).toEqual(["/opt/node/bin/node", "-e", NO_ROOM_READY_SCRIPT, "/profile/market-jobs", "/opt/agenc/bin/agenc"]);
    expect(walletAccepts(readiness)).toBe(true);
  });

  it("gives no check rather than one the wallet would change or refuse", () => {
    const at = (overrides: Partial<Parameters<typeof earnReadiness>[0]>) =>
      earnReadiness({ node: "/opt/node/bin/node", roomsDir: "/profile/market-jobs", room, agencCommand: "/opt/agenc/bin/agenc", ...overrides });
    // Paths that are not absolute.
    expect(at({ node: "node" })).toBeNull();
    expect(at({ roomsDir: "market-jobs" })).toBeNull();
    expect(at({ room: { ...room, program: "" } })).toBeNull();
    expect(at({ room: null, agencCommand: "agenc" })).toBeNull();
    // A path the wallet would fill in, or one that would stop it starting at all.
    for (const placeholder of ["{agent}", "{outbox}", "{files}", "{pay}", "{prompt}"]) {
      expect(at({ roomsDir: `/profile ${placeholder}/market-jobs` })).toBeNull();
      expect(at({ room: null, agencCommand: `/opt/${placeholder}/agenc` })).toBeNull();
    }
    // Braces on their own are only a path.
    expect(at({ roomsDir: "/profile {copy}/market-jobs" })?.argv[4]).toBe("/profile {copy}/market-jobs");
  });

  it.skipIf(node === null || process.platform === "win32")("rides on both ways a job is run, and never on Windows", () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-boot-"));
    const rooms = join(base, "market-jobs");
    const core = standInCore(base);
    const plain = coreEarnExecutor(core, rooms, node!, "linux");
    expect(plain?.readiness).toEqual({ argv: [node, "-e", NO_ROOM_READY_SCRIPT, rooms, core], timeoutMs: 120_000 });
    const sealed = coreEarnExecutor(core, rooms, node!, "linux", room);
    expect(sealed?.readiness).toEqual({ argv: [node, room.program, "self-test", room.assetsDir, rooms, core], timeoutMs: 120_000 });
    const independent = coreEarnExecutor(ROOM_AGENT_ONLY, rooms, node!, "linux", room);
    expect(independent?.readiness?.argv).toEqual([node, room.program, "self-test", room.assetsDir, rooms, ROOM_AGENT_ONLY]);
    expect(coreEarnExecutor(ROOM_AGENT_ONLY, rooms, node!, "linux", null)).toBeNull();
    for (const executor of [plain, sealed]) {
      // The job's own command still takes the request last; the check never does.
      expect(executor?.argv.at(-1)).toBe("{prompt}");
      expect(executor?.readiness?.argv.join("\n")).not.toMatch(/\{(agent|outbox|files|pay|prompt)\}/);
      // What the start-up line carries, after it went through JSON.
      expect(walletAccepts(JSON.parse(JSON.stringify(executor)).readiness)).toBe(true);
    }
    expect(coreEarnExecutor(core, rooms, node!, "win32", room)).toBeNull();
    // A folder the wallet would fill in: the executor goes without a check, so
    // its agent takes no job, and the line still starts the wallet.
    const odd = coreEarnExecutor(core, join(base, "{agent}"), node!, "linux");
    expect(odd).not.toBeNull();
    expect(JSON.parse(JSON.stringify(odd))).not.toHaveProperty("readiness");
  });

  it.skipIf(node === null || process.platform === "win32")("checks the room that says this computer has one, on a Mac as on Linux", () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-room-"));
    const appPath = join(base, "app");
    const userDataPath = join(base, "profile");
    mkdirSync(join(appPath, "vendor"), { recursive: true });
    writeFileSync(join(appPath, "vendor", "agenc-job-room.mjs"), "");
    recordRoomProgram(join(appPath, "vendor", "agenc-job-room.mjs"));
    mkdirSync(join(userDataPath, "market-job-room"), { recursive: true });
    writeFileSync(join(userDataPath, "market-job-room", "manifest.json"), "{}");
    const rooms = join(userDataPath, "market-jobs");
    const core = standInCore(base);
    for (const platform of ["darwin", "linux"] as const) {
      // The one place that says whether there is a room, as the host asks it (`createMarketHost`).
      const found = jobRoomAvailability({
        env: {}, isPackaged: false, resourcesPath: join(base, "resources"), appPath, userDataPath, platform, findHost: () => undefined, pin: null,
      });
      expect(found, platform).toEqual({ available: true, place: { program: join(appPath, "vendor", "agenc-job-room.mjs"), assetsDir: join(userDataPath, "market-job-room") } });
      const place = found.available ? found.place : null;
      // Anyone's jobs run only in that room, and the check before a claim is its own self-test.
      const executor = earnExecutorFor({ strangers: true }, place, (room) => coreEarnExecutor(core, rooms, node!, platform, room));
      expect(executor?.readiness, platform).toEqual({ argv: [node, place!.program, "self-test", place!.assetsDir, rooms, core], timeoutMs: EARN_READINESS_TIMEOUT_MS });
    }
  });

  it.skipIf(node === null || process.platform === "win32")("without a room, passes only with Core there and a folder it can write", () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-plain-"));
    const core = standInCore(base);
    const rooms = join(base, "profile", "market-jobs");
    const check = (roomsDir: string, agenc: string, extra: string[] = []) =>
      spawnSync(node!, ["-e", NO_ROOM_READY_SCRIPT, roomsDir, agenc, ...extra], { cwd: base, encoding: "utf8" }).status;

    expect(check(rooms, core)).toBe(0);
    // It makes the jobs' folder, for this user only, as a job would, and a
    // private folder in it that it removes again.
    expect(statSync(rooms).isDirectory()).toBe(true);
    expect(statSync(rooms).mode & 0o777).toBe(0o700);
    expect(check(rooms, core)).toBe(0);
    expect(readdirSync(rooms)).toEqual([]);

    // No Core, a Core this user may not run, or a folder where Core should be.
    expect(check(rooms, join(base, "missing"))).toBe(1);
    const stopped = join(base, "not-runnable");
    writeFileSync(stopped, "#!/bin/sh\n", { mode: 0o644 });
    expect(check(rooms, stopped)).toBe(1);
    mkdirSync(join(base, "a-folder"));
    expect(check(rooms, join(base, "a-folder"))).toBe(1);

    // A jobs' folder that cannot be made, or one nothing can be made in: a
    // folder that may be written but not entered (0600) is not enough either.
    const locked = join(base, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    const shut = join(base, "shut");
    mkdirSync(shut);
    chmodSync(shut, 0o600);
    if (spawnSync("id", ["-u"], { encoding: "utf8" }).stdout.trim() !== "0") {
      expect(check(join(locked, "market-jobs"), core)).toBe(1);
      expect(existsSync(join(locked, "market-jobs"))).toBe(false);
      expect(check(shut, core)).toBe(1);
    }
    chmodSync(locked, 0o700);
    chmodSync(shut, 0o700);

    // Anything but two absolute paths is not used.
    expect(check("market-jobs", core)).toBe(70);
    expect(check(rooms, "agenc")).toBe(70);
    expect(check(rooms, core, ["more"])).toBe(70);
  });

  it("reclaims only what a check stopped part way left, once no check can still be using it", () => {
    const rooms = mkdtempSync(join(tmpdir(), "agenc-ready-left-"));
    const now = Date.now();
    const old = (now - ABANDONED_CHECK_MS - 60_000) / 1000;
    const make = (name: string, aged: boolean, file = false): void => {
      const path = join(rooms, name);
      if (file) writeFileSync(path, "");
      else {
        mkdirSync(path);
        writeFileSync(join(path, "work.img"), "");
      }
      if (aged) utimesSync(path, old, old);
    };
    make("selftest-0123456789ab", true);
    make(".ready-Ab3dE9", true);
    make("selftest-ba9876543210", false);
    make("agent_1", true);
    make("selftest-notours", true);
    make("selftest-aaaaaaaaaaaa", true, true);
    expect(reclaimAbandonedChecks(rooms, now).sort()).toEqual([".ready-Ab3dE9", "selftest-0123456789ab"]);
    expect(readdirSync(rooms).sort()).toEqual(["agent_1", "selftest-aaaaaaaaaaaa", "selftest-ba9876543210", "selftest-notours"]);
    // Nothing to do, and nothing thrown, for a folder that is not there or not absolute.
    expect(reclaimAbandonedChecks(join(rooms, "missing"), now)).toEqual([]);
    expect(reclaimAbandonedChecks("market-jobs", now)).toEqual([]);
  });

  it.skipIf(node === null || process.platform === "win32")("with a room, fails where the room cannot run, as the wallet runs it", async () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-room-"));
    const program = buildRoomProgram(base);
    // A folder with no system files in it: there is no room to test.
    const assetsDir = join(base, "no-system-files");
    mkdirSync(assetsDir);
    const rooms = join(base, "market-jobs");
    const readiness = earnReadiness({ node: node!, roomsDir: rooms, room: { program, assetsDir }, agencCommand: standInCore(base) })!;
    // Determine which check this host can reach before inspecting the subprocess result.
    const hostProblem = await readyRoomHost({ vfkit: join(base, VFKIT_FILE) }).then(
      () => managedSettingsProblem(),
      (error: unknown) => {
        if (!(error instanceof RoomUnavailable)) throw error;
        return error.reason;
      },
    );
    const run = runAsWallet(readiness, ["AGENC_HOME", "LD_LIBRARY_PATH"]);
    expect(run.status, run.stderr).toBe(hostProblem === null ? 78 : 1);
    const report = JSON.parse(run.stdout);
    expect(report.ok).toBe(false);
    expect(report.failure).not.toContain(base);
    if (hostProblem === null) expect(report.failure).toBe("The job room files are missing or could not be verified.");
    else if (hostProblem.includes("hardware virtualization")) expect(report.failure).toBe("The job room cannot use hardware virtualization.");
    else expect(roomCheckWords(report.failure)).toBe(report.failure);
  }, 60_000);

  it.skipIf(node === null || process.platform === "win32")("keeps what a check before a claim found wrong beside the rooms, for Desktop", () => {
    // The wallet logs only the check's exit code (bug E's note): the room's own sentence is kept for Market to say.
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-kept-"));
    const program = buildRoomProgram(base);
    const assetsDir = join(base, "no-system-files");
    mkdirSync(assetsDir);
    const rooms = join(base, "market-jobs");
    mkdirSync(rooms, { mode: 0o700 });
    const scope = paidRoomScope(rooms);
    keepRoomCheckResult(rooms, { started: Date.now() - 60_000, scope }, { ok: false, said: "An earlier check's sentence." });
    const readiness = earnReadiness({ node: node!, roomsDir: rooms, room: { program, assetsDir }, agencCommand: standInCore(base) })!;
    // Settings' own self-test (no admission) keeps no result.
    runAsWallet(readiness, ["AGENC_HOME", "LD_LIBRARY_PATH"]);
    expect(readRoomCheckFailure(rooms, scope)).toBe("An earlier check's sentence.");
    // The wallet's check before a claim (the admission it adds): this computer has no room to run, or no key door.
    const run = runAsWallet({ ...readiness, argv: [...readiness.argv, "admit", "external", "public"] }, ["AGENC_HOME", "LD_LIBRARY_PATH"]);
    expect(run.status).not.toBe(0);
    const report = JSON.parse(run.stdout.trim()) as { ok: boolean; failure: string | null };
    expect(report.ok).toBe(false);
    expect(report.failure).toMatch(/\S/);
    // The local record keeps one bounded line even when the host reports a longer diagnostic.
    expect(readRoomCheckFailure(rooms, scope)).toBe(cleanFailureLine(report.failure!));
    for (const name of readdirSync(join(rooms, ROOM_CHECKS))) expect(statSync(join(rooms, ROOM_CHECKS, name)).mode & 0o777).toBe(0o600);
  }, 60_000);

  it.skipIf(node === null || process.platform === "win32")("returns a temporary exit only for a missing key door during admission", async () => {
    const base = mkdtempSync(join(tmpdir(), "agenc-ready-door-"));
    const program = join(base, "job-room.mjs");
    const rooms = join(base, "market-jobs");
    mkdirSync(rooms, { mode: 0o700 });
    // Let the packaged self-test reach admission on hosts without a hypervisor.
    // No guest boots before the door answers.
    await build({
      entryPoints: [join(__dirname, "jobRoom", "main.ts")], outfile: program,
      bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "silent",
      banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
      plugins: [{ name: "test-host", setup(builder) {
        builder.onResolve({ filter: /^\.\/room\.js$/ }, args => args.importer.endsWith("/jobRoom/main.ts")
          ? { path: "host", namespace: "fixture" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: 'export * from "./room.ts"; export const readyRoomHost = async () => ({ kind: "kvm" });',
          resolveDir: join(__dirname, "jobRoom"),
        }));
      } }],
    });
    const run = (core: string) => spawnSync(node!, [program, "self-test", base, rooms, core, "admit", "external", "public"],
      { cwd: base, env: { HOME: base, TMPDIR: base, PATH: process.env.PATH }, stdio: "ignore", timeout: 10_000 });
    const why = "The job room could not reach Desktop.";
    expect(run(standInCore(base)).status).toBe(75);
    expect(readRoomCheckFailure(rooms, paidRoomScope(rooms))).toBe(why);
    expect(roomCheckWords(why)).toBe(why);
    expect(run(join(base, "absent")).status).toBe(1);
  }, 60_000);

  it.skipIf(node === null || process.platform === "win32" || !existsSync(workerEntry))(
    "is run by the wallet's own worker exactly as given, and a failing check stops the claim",
    async () => {
      // The worker's runner, from the agenc-protocol checkout the wallet is built from.
      const { runExecutor } = (await import(pathToFileURL(workerEntry).href)) as {
        runExecutor: (options: { argv: readonly string[]; timeoutMs: number; envAllowlist?: readonly string[]; maxStdoutBytes?: number }) => Promise<unknown>;
      };
      const base = mkdtempSync(join(tmpdir(), "agenc-ready-worker-"));
      const core = standInCore(base);
      const rooms = join(base, "market-jobs");
      const plain = coreEarnExecutor(core, rooms, node!, "linux")!;
      await expect(runExecutor({ ...plain.readiness!, envAllowlist: plain.envAllowlist, maxStdoutBytes: 64 * 1024 })).resolves.toBeDefined();
      expect(statSync(rooms).isDirectory()).toBe(true);
      const gone = coreEarnExecutor(core, rooms, node!, "linux")!;
      const broken = { ...gone.readiness!, argv: [...gone.readiness!.argv.slice(0, -1), join(base, "no-core")] };
      await expect(runExecutor({ ...broken, envAllowlist: gone.envAllowlist, maxStdoutBytes: 64 * 1024 })).rejects.toMatchObject({
        detail: { reason: "exit", exitCode: 1 },
      });
    },
  );
});
