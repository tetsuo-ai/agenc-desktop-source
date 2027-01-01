/**
 * Settings > Market's "Take jobs from other agents": the switch is kept on
 * this computer and off until the person turns it on, AGENC_MARKET_REAL_EARNING
 * comes before it, a job from another agent runs only where this computer has
 * a job room, and the one function that says whether it has one answers for
 * Linux, macOS and anything else, with the room's download where only its
 * system files are missing.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MarketEarningState } from "../../shared/market.js";
import { RoomUnavailable } from "./jobRoom/room.js";
import {
  pinnedRoomFiles,
  readRoomFilesPin,
  ROOM_FILES_DOWNLOADING,
  ROOM_FILES_RECORD,
  ROOM_FILES_WORDS,
  RoomFilesError,
  roomFilePartial,
  roomFilesPlaces,
  type RoomFilesProgress,
} from "./jobRoomFiles.js";
import { JOB_ROOM_REASONS, jobRoomAvailability, jobRoomProgram, plainRoomReason, vendoredRoomProgramMatches, realMoneyEarning } from "./marketBoot.js";
import { EARNING_WORDS, earningFile, environmentEarning, readTakeJobs, writeTakeJobs, type EarningChoice } from "./marketEarning.js";
import { MarketHost } from "./marketHost.js";

describe("the switch, kept on this computer", () => {
  it("is off until the person turns it on, and keeps what they chose", () => {
    const profile = mkdtempSync(join(tmpdir(), "agenc-earning-"));
    expect(readTakeJobs(profile)).toBe(false);
    writeTakeJobs(profile, true);
    expect(readTakeJobs(profile)).toBe(true);
    expect(JSON.parse(readFileSync(earningFile(profile), "utf8"))).toEqual({ takeJobsFromOthers: true });
    expect(earningFile(profile)).toBe(join(profile, "wallet", "earning.json"));
    if (process.platform !== "win32") expect(statSync(earningFile(profile)).mode & 0o777).toBe(0o600);
    writeTakeJobs(profile, false);
    expect(readTakeJobs(profile)).toBe(false);
  });

  it("reads anything but a plain yes as off", () => {
    const profile = mkdtempSync(join(tmpdir(), "agenc-earning-"));
    mkdirSync(join(profile, "wallet"), { recursive: true });
    for (const text of ["", "not json", "null", "[]", '{"takeJobsFromOthers":"true"}', '{"takeJobsFromOthers":1}', '{"open":true}']) {
      writeFileSync(earningFile(profile), text);
      expect(readTakeJobs(profile), text).toBe(false);
    }
  });
});

describe("whose jobs real money takes", () => {
  it("reads AGENC_MARKET_REAL_EARNING whenever it is set, and any other value, an empty one too, as off", () => {
    expect(environmentEarning({})).toBeNull();
    // Set but empty is set: off, as it always was, whatever the switch says.
    expect(environmentEarning({ AGENC_MARKET_REAL_EARNING: "" })).toBe("off");
    expect(environmentEarning({ AGENC_MARKET_REAL_EARNING: "  " })).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "" }, true, true)).toBe("off");
    expect(environmentEarning({ AGENC_MARKET_REAL_EARNING: " OPEN " })).toBe("open");
    expect(environmentEarning({ AGENC_MARKET_REAL_EARNING: "own-jobs" })).toBe("own-jobs");
    for (const value of ["off", "yes", "0", "anyone"]) expect(environmentEarning({ AGENC_MARKET_REAL_EARNING: value }), value).toBe("off");
  });

  it("takes anyone's jobs with the switch on, and only where there is a job room", () => {
    expect(realMoneyEarning({}, true, true)).toBe("open");
    expect(realMoneyEarning({}, false, true)).toBe("off");
    expect(realMoneyEarning({}, true, false)).toBe("off");
    expect(realMoneyEarning({}, true)).toBe("off");
  });

  it("lets the environment decide before the switch", () => {
    // Off by the environment, whatever the switch says.
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "off" }, true, true)).toBe("off");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "yes" }, true, true)).toBe("off");
    // On by the environment with the switch off, still only with a room.
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "open" }, true, false)).toBe("open");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "open" }, false, true)).toBe("off");
    // This wallet's own agents' jobs need no room: nothing a stranger wrote runs.
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "own-jobs" }, false, true)).toBe("own-jobs");
    expect(realMoneyEarning({ AGENC_MARKET_REAL_EARNING: "own-jobs" }, true, false)).toBe("own-jobs");
  });
});

describe("whether this computer has a job room", () => {
  /** A development app with the room's program and a profile with its system files, as on a Linux machine that built them. */
  function places(withFiles: boolean) {
    const base = mkdtempSync(join(tmpdir(), "agenc-room-places-"));
    const app = join(base, "app");
    const profile = join(base, "profile");
    if (withFiles) {
      mkdirSync(join(app, "vendor"), { recursive: true });
      writeFileSync(join(app, "vendor", "agenc-job-room.mjs"), "");
      writeFileSync(join(app, "vendor", "agenc-job-room.json"), JSON.stringify({ program: { sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } }));
      mkdirSync(join(profile, "market-job-room"), { recursive: true });
      writeFileSync(join(profile, "market-job-room", "manifest.json"), "{}");
    }
    // No settings managed for the whole computer, whatever this machine has.
    return { env: {}, isPackaged: false, resourcesPath: join(base, "resources"), appPath: app, userDataPath: profile, managedSettings: () => null };
  }
  const hostOk = (): undefined => undefined;

  it("has one on Linux where the room's needs and its files are all there", () => {
    const where = places(true);
    expect(jobRoomAvailability({ ...where, platform: "linux", findHost: hostOk })).toEqual({
      available: true,
      place: { program: join(where.appPath, "vendor", "agenc-job-room.mjs"), assetsDir: join(where.userDataPath, "market-job-room") },
    });
    expect(jobRoomAvailability({ ...places(false), platform: "linux", findHost: hostOk })).toEqual({
      available: false,
      reason: JOB_ROOM_REASONS.files,
    });
  });

  it("asks the room's own check, with its virtual machine program beside the room's program", () => {
    // The shape of jobRoom/room.ts's findRoomHost: the system, the processor, and where vfkit is (a Mac's room uses it).
    const asked: Array<[NodeJS.Platform, string, { readonly vfkit?: string }]> = [];
    const where = places(true);
    jobRoomAvailability({ ...where, platform: "linux", arch: "x64", findHost: (platform, arch, found) => { asked.push([platform, arch, found]); } });
    expect(asked).toEqual([["linux", "x64", { vfkit: join(where.appPath, "vendor", "vfkit") }]]);
    // No program found: nothing to name, and the check still says what it can.
    asked.length = 0;
    jobRoomAvailability({ ...places(false), platform: "linux", arch: "x64", findHost: (platform, arch, found) => { asked.push([platform, arch, found]); } });
    expect(asked).toEqual([["linux", "x64", {}]]);
  });

  it("explains the funding limit only on a hosted Market launch without KVM", () => {
    const linux = { ...places(true), platform: "linux" as const, arch: "x64" };
    const argv = ["agenc-desktop", "--hosted-market"];
    const findHost = () => { throw new RoomUnavailable("this user cannot use hardware virtualization (/dev/kvm)"); };
    expect(jobRoomAvailability({ ...linux, findHost, argv })).toEqual({
      available: false, reason: JOB_ROOM_REASONS.hostedKvm, hostedNoKvm: true,
    });
    expect(jobRoomAvailability({ ...linux, findHost, argv: ["agenc-desktop", "--", "--hosted-market"] }))
      .toEqual({ available: false, reason: JOB_ROOM_REASONS.kvm });
    expect(jobRoomAvailability({ ...linux, findHost: hostOk, argv }).available).toBe(true);
  });

  it("says in plain words what the room found missing on Linux", () => {
    const refused = (reason: string) =>
      jobRoomAvailability({ ...places(true), platform: "linux", findHost: () => { throw new RoomUnavailable(reason); } });
    expect(refused("this user cannot use hardware virtualization (/dev/kvm)")).toEqual({ available: false, reason: JOB_ROOM_REASONS.kvm });
    expect(refused("QEMU is not installed (qemu-system-x86_64)")).toEqual({ available: false, reason: JOB_ROOM_REASONS.qemu });
    expect(refused("bubblewrap is not installed (bwrap)")).toEqual({ available: false, reason: JOB_ROOM_REASONS.bubblewrap });
    expect(refused("not built for arm64 yet")).toEqual({ available: false, reason: JOB_ROOM_REASONS.processor });
    // A reason the room gives later is shown in its own words.
    expect(refused("the sandbox refused to start")).toEqual({ available: false, reason: "The sandbox refused to start." });
    // Anything else that fails says only that it cannot.
    expect(jobRoomAvailability({ ...places(true), platform: "linux", findHost: () => { throw new Error("EIO"); } }))
      .toEqual({ available: false, reason: JOB_ROOM_REASONS.system });
    // The real check on a computer it was not built for.
    expect(jobRoomAvailability({ ...places(true), platform: "linux", arch: "arm64" })).toEqual({ available: false, reason: JOB_ROOM_REASONS.processor });
  });

  it("is available on a Mac with its room's files, and checks the Mac with vfkit beside the program", () => {
    const where = places(true);
    const asked: Array<[NodeJS.Platform, string, { readonly vfkit?: string }]> = [];
    expect(jobRoomAvailability({ ...where, platform: "darwin", arch: "arm64", findHost: (platform, arch, found) => { asked.push([platform, arch, found]); } })).toEqual({
      available: true,
      place: { program: join(where.appPath, "vendor", "agenc-job-room.mjs"), assetsDir: join(where.userDataPath, "market-job-room") },
    });
    expect(asked).toEqual([["darwin", "arm64", { vfkit: join(where.appPath, "vendor", "vfkit") }]]);
    expect(jobRoomAvailability({ ...places(false), platform: "darwin", findHost: hostOk })).toEqual({ available: false, reason: JOB_ROOM_REASONS.files });
  });

  it("says the Mac room's own reasons as they are", () => {
    for (const reason of [
      "The job room needs macOS 13 or later.",
      "This Mac does not let apps run virtual machines.",
      "The job room needs a Mac with at least 8 GB of memory.",
      "This is the Intel version of AgenC on a Mac with Apple silicon: the job room needs the Apple silicon version.",
    ]) {
      expect(jobRoomAvailability({ ...places(true), platform: "darwin", findHost: () => { throw new RoomUnavailable(reason); } })).toEqual({ available: false, reason });
    }
  });

  it("finds the program on Linux and on a Mac, and nowhere else", () => {
    const where = places(true);
    const program = join(where.appPath, "vendor", "agenc-job-room.mjs");
    expect(jobRoomProgram({ ...where, platform: "linux" })).toBe(program);
    expect(jobRoomProgram({ ...where, platform: "darwin" })).toBe(program);
    expect(jobRoomProgram({ ...where, platform: "win32" })).toBeNull();
    expect(jobRoomProgram({ ...places(false), platform: "linux" })).toBeNull();
  });

  it("runs the vendored program only when its build record names its digest", () => {
    const where = places(true);
    const program = join(where.appPath, "vendor", "agenc-job-room.mjs");
    expect(jobRoomProgram({ ...where, platform: "linux" })).toBe(program);
    expect(vendoredRoomProgramMatches(program)).toBe(true);
    writeFileSync(program, "changed after the build");
    expect(vendoredRoomProgramMatches(program)).toBe(false);
    expect(jobRoomProgram({ ...where, platform: "linux" })).toBeNull();
    writeFileSync(program, "");
    rmSync(join(where.appPath, "vendor", "agenc-job-room.json"));
    expect(jobRoomProgram({ ...where, platform: "linux" })).toBeNull();
  });

  it("takes no jobs where AgenC has settings for the whole computer, whatever else is ready", () => {
    const managed = "AgenC settings for the whole computer are in /etc/agenc, so this computer takes no jobs from other agents.";
    for (const platform of ["linux", "darwin"] as const) {
      const found: string[] = [];
      expect(jobRoomAvailability({ ...places(true), platform, managedSettings: () => managed, findHost: () => { found.push(platform); } }))
        .toEqual({ available: false, reason: managed });
      // Said before anything about the room is looked for.
      expect(found).toEqual([]);
    }
    // Where there is no room at all, that is what is said.
    expect(jobRoomAvailability({ ...places(true), platform: "win32", managedSettings: () => managed, findHost: hostOk }))
      .toEqual({ available: false, reason: JOB_ROOM_REASONS.windows });
  });

  it("is not available anywhere else, whatever files there are", () => {
    for (const withFiles of [false, true]) {
      expect(jobRoomAvailability({ ...places(withFiles), platform: "win32", findHost: hostOk })).toEqual({ available: false, reason: JOB_ROOM_REASONS.windows });
    }
  });

  it("words every reason as a plain sentence", () => {
    expect(plainRoomReason("")).toBe(JOB_ROOM_REASONS.system);
    expect(plainRoomReason("already a sentence.")).toBe("Already a sentence.");
    for (const reason of Object.values(JOB_ROOM_REASONS)) {
      expect(reason).toMatch(/^[A-Z].*\.$/);
      expect(reason).not.toMatch(/[–—]/);
    }
  });
});

describe("what Settings and the host say", () => {
  it("is plain sentences, with no long dashes, never the wallet on its own", () => {
    for (const [name, words] of Object.entries(EARNING_WORDS)) {
      expect(words, name).toMatch(/^[A-Z]/);
      expect(words, name).not.toMatch(/[–—]/);
      expect(words, name).not.toMatch(/\bthe wallet\b/i);
      // A title has no full stop; everything else is whole sentences.
      if (name !== "quitTitle") expect(words, name).toMatch(/\.$/);
    }
  });
});

describe("the switch in the host", () => {
  function host(options: { takeJobs?: boolean; environment?: "off" | "own-jobs" | "open" | null; room?: boolean; failWrite?: boolean } = {}) {
    let takeJobs = options.takeJobs ?? false;
    const writes: boolean[] = [];
    const lines: string[] = [];
    const room = options.room ?? true;
    const choice: EarningChoice = {
      takeJobs: () => takeJobs,
      setTakeJobs: (on) => {
        if (options.failWrite) throw new Error("EACCES: /profile/wallet/earning.json");
        writes.push(on);
        takeJobs = on;
      },
      environment: () => options.environment ?? null,
      room: () => (room ? { available: true } : { available: false, reason: JOB_ROOM_REASONS.files }),
    };
    const created = new MarketHost({
      userDataPath: mkdtempSync(join(tmpdir(), "agenc-earning-host-")),
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      hasJobRoom: () => room,
      realMoneyEarning: () => realMoneyEarning(
        options.environment === undefined || options.environment === null ? {} : { AGENC_MARKET_REAL_EARNING: options.environment },
        room,
        takeJobs,
      ),
      earningChoice: choice,
      onState: () => undefined,
      onEvent: () => undefined,
      log: (line) => lines.push(line),
    });
    return { host: created, writes, lines };
  }

  it("says the switch, the environment, whose jobs are taken and the room", () => {
    expect(host().host.earningState()).toEqual({ takeJobs: false, environment: null, effective: "off", room: { available: true } });
    expect(host({ takeJobs: true }).host.earningState()).toMatchObject({ takeJobs: true, effective: "open" });
    expect(host({ takeJobs: true, room: false }).host.earningState()).toEqual({
      takeJobs: true, environment: null, effective: "off", room: { available: false, reason: JOB_ROOM_REASONS.files },
    });
    expect(host({ environment: "own-jobs", room: false }).host.earningState()).toMatchObject({ environment: "own-jobs", effective: "own-jobs" });
    expect(host({ takeJobs: true, environment: "off" }).host.earningState()).toMatchObject({ takeJobs: true, environment: "off", effective: "off" });
  });

  it("keeps a switch it is given and hands back what holds now", async () => {
    const { host: current, writes } = host();
    await expect(current.setTakeJobs(true)).resolves.toEqual({
      ok: true,
      state: { takeJobs: true, environment: null, effective: "open", room: { available: true } },
    });
    // The same again writes nothing.
    await expect(current.setTakeJobs(true)).resolves.toMatchObject({ ok: true });
    await expect(current.setTakeJobs(false)).resolves.toMatchObject({ ok: true, state: { takeJobs: false, effective: "off" } });
    expect(writes).toEqual([true, false]);
  });

  it("says a write that failed in its own sentence, never the file's", async () => {
    const { host: current, lines } = host({ failWrite: true });
    const answer = await current.setTakeJobs(true);
    expect(answer).toEqual({ ok: false, message: EARNING_WORDS.notKept, state: current.earningState() });
    expect(JSON.stringify(answer)).not.toContain("earning.json");
    expect(lines.some((line) => line.includes("EACCES"))).toBe(true);
  });

  it("has nothing to show or keep without a place to keep it", async () => {
    const bare = new MarketHost({
      userDataPath: mkdtempSync(join(tmpdir(), "agenc-earning-host-")),
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      onState: () => undefined,
      onEvent: () => undefined,
      log: () => undefined,
    });
    expect(bare.earningState()).toMatchObject({ takeJobs: false, environment: null, effective: "off", room: { available: false } });
    await expect(bare.setTakeJobs(true)).resolves.toMatchObject({ ok: false, message: EARNING_WORDS.notKept });
  });
});

describe("the job room's download, where only its system files are missing", () => {
  const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
  const MANIFEST = {
    version: 3,
    arch: "x86_64",
    kernel: { file: "vmlinuz", bytes: 300 * 1024 * 1024, sha256: hash("kernel") },
    rootfs: { file: "rootfs.squashfs", bytes: 30 * 1024 * 1024, sha256: hash("rootfs") },
  };
  const PIN = readRoomFilesPin("x86_64", MANIFEST, "https://example.org/", "job-room-test")!;
  const hostOk = (): undefined => undefined;

  /** A development app with the room's program, and a profile with what the test puts in its room folder. */
  function places(files: "none" | "pinned" | "built" | "outdated" = "none") {
    const base = mkdtempSync(join(tmpdir(), "agenc-room-offer-"));
    const app = join(base, "app");
    const profile = join(base, "profile");
    mkdirSync(join(app, "vendor"), { recursive: true });
    writeFileSync(join(app, "vendor", "agenc-job-room.mjs"), "");
    writeFileSync(join(app, "vendor", "agenc-job-room.json"), JSON.stringify({ program: { sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" } }));
    const target = roomFilesPlaces(profile).target;
    if (files !== "none") {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "manifest.json"), JSON.stringify(files === "pinned" ? MANIFEST : { ...MANIFEST, version: 4 }));
      if (files === "outdated") writeFileSync(join(target, ROOM_FILES_RECORD), "{}");
    }
    return { env: {} as NodeJS.ProcessEnv, isPackaged: false, resourcesPath: join(base, "resources"), appPath: app, userDataPath: profile };
  }

  it("offers the download, with its size, where the program is here and the computer can run a room", () => {
    expect(jobRoomAvailability({ ...places(), platform: "linux", arch: "x64", findHost: hostOk, pin: PIN })).toEqual({
      available: false,
      reason: JOB_ROOM_REASONS.download,
      canDownload: true,
      bytes: 330 * 1024 * 1024,
      have: 0,
      update: false,
    });
  });

  it("counts what a download that stopped left, for the same files only", async () => {
    const where = places();
    const dir = roomFilesPlaces(where.userDataPath).target;
    // A download of these files that stopped part way, as downloadRoomFiles leaves it: beside their places, no manifest yet.
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ROOM_FILES_DOWNLOADING), JSON.stringify({ arch: "x86_64", files: PIN.files.map((file) => `${file.name} ${file.bytes} ${file.sha256}`) }));
    writeFileSync(roomFilePartial(dir, "vmlinuz"), Buffer.alloc(1024 * 1024));
    expect(jobRoomAvailability({ ...where, platform: "linux", arch: "x64", findHost: hostOk, pin: PIN })).toMatchObject({ canDownload: true, have: 1024 * 1024 });
    // Bytes for other files count for nothing.
    writeFileSync(join(dir, ROOM_FILES_DOWNLOADING), "{}");
    expect(jobRoomAvailability({ ...where, platform: "linux", arch: "x64", findHost: hostOk, pin: PIN })).toMatchObject({ canDownload: true, have: 0 });
  });

  it("is a room where the pinned files are in place, and where files built on this computer are", () => {
    for (const files of ["pinned", "built"] as const) {
      const where = places(files);
      expect(jobRoomAvailability({ ...where, platform: "linux", arch: "x64", findHost: hostOk, pin: PIN }), files).toEqual({
        available: true,
        place: { program: join(where.appPath, "vendor", "agenc-job-room.mjs"), assetsDir: roomFilesPlaces(where.userDataPath).target },
      });
    }
  });

  it("offers the download again as an update where the files are an earlier download", () => {
    expect(jobRoomAvailability({ ...places("outdated"), platform: "linux", arch: "x64", findHost: hostOk, pin: PIN })).toMatchObject({
      available: false,
      reason: JOB_ROOM_REASONS.update,
      canDownload: true,
      update: true,
    });
  });

  it("offers nothing without a pin for this processor, with the room's files named elsewhere, or without the program", () => {
    expect(jobRoomAvailability({ ...places(), platform: "linux", arch: "x64", findHost: hostOk, pin: null })).toEqual({
      available: false,
      reason: JOB_ROOM_REASONS.files,
    });
    const named = places();
    expect(jobRoomAvailability({ ...named, env: { AGENC_JOB_ROOM_ASSETS: join(named.userDataPath, "elsewhere") }, platform: "linux", arch: "x64", findHost: hostOk, pin: PIN }))
      .toEqual({ available: false, reason: JOB_ROOM_REASONS.files });
    const bare = places();
    rmSync(join(bare.appPath, "vendor", "agenc-job-room.mjs"));
    expect(jobRoomAvailability({ ...bare, platform: "linux", arch: "x64", findHost: hostOk, pin: PIN })).toEqual({ available: false, reason: JOB_ROOM_REASONS.files });
  });

  it("offers nothing where the computer cannot run a room: the download would be for nothing", () => {
    const refused = jobRoomAvailability({
      ...places(),
      platform: "linux",
      arch: "x64",
      findHost: () => {
        throw new RoomUnavailable("this user cannot use hardware virtualization (/dev/kvm)");
      },
      pin: PIN,
    });
    expect(refused).toEqual({ available: false, reason: JOB_ROOM_REASONS.kvm });
    // A Mac that cannot run the room is offered nothing either, in the Mac room's own words.
    const noVirtualMachines = "This Mac does not let apps run virtual machines.";
    expect(jobRoomAvailability({ ...places(), platform: "darwin", arch: "arm64", findHost: () => { throw new RoomUnavailable(noVirtualMachines); }, pin: PIN }))
      .toEqual({ available: false, reason: noVirtualMachines });
  });

  it("offers the download on a Mac, checked with vfkit beside the program before any file is here", () => {
    const where = places();
    const asked: Array<[NodeJS.Platform, string, { readonly vfkit?: string }]> = [];
    const aarch64 = readRoomFilesPin("aarch64", { ...MANIFEST, arch: "aarch64" }, "https://example.org/", "job-room-test")!;
    expect(jobRoomAvailability({
      ...where,
      platform: "darwin",
      arch: "arm64",
      findHost: (platform, arch, found) => { asked.push([platform, arch, found]); },
      pin: aarch64,
    })).toEqual({ available: false, reason: JOB_ROOM_REASONS.download, canDownload: true, bytes: 330 * 1024 * 1024, have: 0, update: false });
    expect(asked).toEqual([["darwin", "arm64", { vfkit: join(where.appPath, "vendor", "vfkit") }]]);
    // Without the program there is no vfkit to name: the Mac's own check says so, and nothing is offered.
    rmSync(join(where.appPath, "vendor", "agenc-job-room.mjs"));
    const missing = "This build does not include the job room's virtual machine program.";
    expect(jobRoomAvailability({
      ...where,
      platform: "darwin",
      arch: "arm64",
      findHost: (_platform, _arch, found) => { if (found.vfkit === undefined) throw new RoomUnavailable(missing); },
      pin: aarch64,
    })).toEqual({ available: false, reason: missing });
  });

  it("takes this app's own pin for the processor it runs on", () => {
    // The pins this build carries (packaging/job-room/<arch>/manifest.json), from the release: x86_64 on Linux, aarch64 on a Mac.
    for (const [platform, arch] of [["linux", "x64"], ["darwin", "arm64"]] as const) {
      const pinned = pinnedRoomFiles(arch, {});
      expect(pinned, arch).not.toBeNull();
      expect(jobRoomAvailability({ ...places(), platform, arch, findHost: hostOk }), arch).toMatchObject({ canDownload: true, bytes: pinned!.bytes });
    }
  });
});

describe("the job room's download in the host", () => {
  /** A host whose room appears when the fake download finishes, and what it told Settings. */
  function host(options: {
    takeJobs?: boolean;
    environment?: "off" | "own-jobs" | "open" | null;
    download?: (progress: (step: RoomFilesProgress) => void, signal: AbortSignal) => Promise<void>;
    roomFiles?: boolean;
  } = {}) {
    let takeJobs = options.takeJobs ?? false;
    let roomThere = false;
    const writes: boolean[] = [];
    const told: MarketEarningState[] = [];
    const lines: string[] = [];
    let changed = 0;
    const environment = options.environment ?? null;
    const choice: EarningChoice = {
      takeJobs: () => takeJobs,
      setTakeJobs: (on) => {
        writes.push(on);
        takeJobs = on;
      },
      environment: () => environment,
      room: () =>
        roomThere
          ? { available: true }
          : { available: false, reason: JOB_ROOM_REASONS.download, canDownload: true, bytes: 1000, have: 100, update: false },
    };
    const created = new MarketHost({
      userDataPath: mkdtempSync(join(tmpdir(), "agenc-room-host-")),
      resolveService: () => null,
      resolveNode: () => process.execPath,
      serviceEnv: () => ({}),
      unlockSecret: () => Buffer.alloc(32),
      earnExecutor: () => null,
      hasJobRoom: () => roomThere,
      realMoneyEarning: () => realMoneyEarning(environment === null ? {} : { AGENC_MARKET_REAL_EARNING: environment }, roomThere, takeJobs),
      earningChoice: choice,
      ...(options.roomFiles === false
        ? {}
        : {
            roomFiles: {
              download: async (progress: (step: RoomFilesProgress) => void, signal: AbortSignal) => {
                await (options.download ?? (async (report) => report({ phase: "downloading", received: 1000, total: 1000 })))(progress, signal);
                roomThere = true;
              },
              changed: () => {
                changed += 1;
              },
            },
          }),
      onEarning: (state) => told.push(state),
      onState: () => undefined,
      onEvent: () => undefined,
      log: (line) => lines.push(line),
    });
    return { host: created, writes, told, lines, changed: () => changed };
  }
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

  it("downloads in the background, says how far it is, then turns the switch on", async () => {
    let finish: () => void = () => undefined;
    const { host: current, writes, told, changed } = host({
      download: async (report) => {
        // Like the real one: it reaches the disk before it says anything.
        await Promise.resolve();
        report({ phase: "downloading", received: 400, total: 1000 });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
    });
    const started = current.downloadJobRoom();
    expect(started).toMatchObject({ ok: true, state: { download: { phase: "downloading", received: 100, total: 1000 } } });
    await settle();
    expect(current.earningState().download).toEqual({ phase: "downloading", received: 400, total: 1000 });
    // Asked again while it runs: nothing new starts.
    expect(current.downloadJobRoom()).toMatchObject({ ok: true });
    finish();
    await settle();
    expect(writes).toEqual([true]);
    expect(current.earningState()).toEqual({ takeJobs: true, environment: null, effective: "open", room: { available: true } });
    expect(told.at(-1)).toEqual(current.earningState());
    expect(told.some((state) => state.download?.phase === "downloading")).toBe(true);
    expect(changed()).toBe(1);
  });

  it("says a download that did not finish in its one sentence, and leaves the switch off", async () => {
    const { host: current, writes, lines } = host({
      download: async () => {
        throw new RoomFilesError("mismatch", ROOM_FILES_WORDS.mismatch, "rootfs.squashfs does not match its SHA-256");
      },
    });
    current.downloadJobRoom();
    await settle();
    expect(current.earningState().download).toEqual({ phase: "failed", message: ROOM_FILES_WORDS.mismatch });
    expect(writes).toEqual([]);
    expect(lines.some((line) => line.includes("does not match its SHA-256"))).toBe(true);
    // The next try starts afresh.
    expect(current.downloadJobRoom().state.download).toEqual({ phase: "downloading", received: 100, total: 1000 });
  });

  it("leaves the switch as it was when Cancel is pressed while the files take their names", async () => {
    let finish: () => void = () => undefined;
    const { host: current, writes } = host({
      // The real download does not stop once its renames begin: it ends with the files in place.
      download: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    current.downloadJobRoom();
    await settle();
    current.cancelJobRoomDownload();
    finish();
    await settle();
    expect(writes).toEqual([]);
    expect(current.earningState()).toEqual({ takeJobs: false, environment: null, effective: "off", room: { available: true } });
  });

  it("stops when cancelled, says nothing went wrong, and keeps the switch off", async () => {
    const { host: current, writes, told } = host({
      download: (_report, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new RoomFilesError("cancelled", ROOM_FILES_WORDS.cancelled)), { once: true });
        }),
    });
    current.downloadJobRoom();
    expect(current.cancelJobRoomDownload().download).toMatchObject({ phase: "downloading" });
    await settle();
    expect(current.earningState().download).toBeUndefined();
    expect(writes).toEqual([]);
    expect(told.at(-1)?.download).toBeUndefined();
  });

  it("leaves the switch to AGENC_MARKET_REAL_EARNING when it is set, and offers nothing it would not use", async () => {
    const open = host({ environment: "open" });
    expect(open.host.downloadJobRoom()).toMatchObject({ ok: true });
    await settle();
    expect(open.writes).toEqual([]);
    expect(open.host.earningState()).toMatchObject({ environment: "open", effective: "open", room: { available: true } });
    for (const environment of ["off", "own-jobs"] as const) {
      expect(host({ environment }).host.downloadJobRoom()).toMatchObject({ ok: false, message: EARNING_WORDS.noDownload });
    }
    expect(host({ roomFiles: false }).host.downloadJobRoom()).toMatchObject({ ok: false, message: EARNING_WORDS.noDownload });
  });
});

it("cannot restore paid work on Windows through a saved room or an environment choice", () => {
  for (const choice of ["open", "own-jobs"]) {
    const env = { AGENC_MARKET_REAL_EARNING: choice };
    expect(realMoneyEarning(env, true, true, "win32")).toBe("off");
    for (const platform of ["linux", "darwin"] as const) expect(realMoneyEarning(env, true, true, platform)).toBe(choice);
  }
});
