import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pinFile, pinFrom, programRecord, recordFile } from "./build-job-room.mjs";
import { readVfkitPin, VFKIT_FILE, VFKIT_LICENSE_FILE, VFKIT_PIN_FILE } from "./fetch-vfkit.mjs";
import { JOB_ROOM_PROGRAM, stageJobRoom } from "./stage-job-room.mjs";
import { APP_SWITCHES_PATH, appSwitchesRecord } from "./plan-paid-jobs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const roomPin = (arch, fill) => ({
  version: 3,
  arch,
  kernel: { file: "kernel", bytes: 10, sha256: fill.repeat(64) },
  rootfs: { file: "rootfs.squashfs", bytes: 20, sha256: String.fromCharCode(fill.charCodeAt(0) + 1).repeat(64) },
});

/**
 * Stand in for `npm run build:job-room`: a program holding the pins for `arches`, and its
 * record beside it, written as the build writes it.
 */
function buildProgram(root, arches, planPaidJobs = true) {
  const pins = {};
  const sources = {};
  for (const arch of arches) {
    const bytes = readFileSync(pinFile(root, arch));
    pins[arch] = pinFrom(JSON.parse(bytes.toString("utf8")), arch);
    sources[arch] = sha256(bytes);
  }
  const program = Buffer.from(`// the job room\nconst pins = ${JSON.stringify(pins)};\n`);
  writeFileSync(join(root, JOB_ROOM_PROGRAM), program);
  writeFileSync(recordFile(join(root, JOB_ROOM_PROGRAM)), JSON.stringify(programRecord(program, pins, sources, planPaidJobs)));
  return program;
}

/** A project with a built job room program, its pins, a fetched vfkit and a pin naming it: the plan on, as a release has it. */
function project(t, { program = true, arches = ["aarch64", "x86_64"], planPaidJobs = true, appPlanPaidJobs = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-job-room-stage-test-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "vendor"), { recursive: true });
  mkdirSync(join(root, "packaging"), { recursive: true });
  for (const [arch, fill] of [["aarch64", "a"], ["x86_64", "c"]]) {
    mkdirSync(dirname(pinFile(root, arch)), { recursive: true });
    writeFileSync(pinFile(root, arch), JSON.stringify(roomPin(arch, fill)));
  }
  const built = program ? buildProgram(root, arches, planPaidJobs) : null;
  // The app's own record of the switch it was compiled with, as electron-vite build writes it.
  for (const target of ["main", "renderer"]) {
    mkdirSync(join(root, "out", target), { recursive: true });
    writeFileSync(join(root, "out", target, "build-switches.json"), appSwitchesRecord(appPlanPaidJobs));
  }
  const binary = Buffer.from("vfkit bytes");
  const license = Buffer.from("Apache License");
  writeFileSync(join(root, VFKIT_FILE), binary);
  writeFileSync(join(root, VFKIT_LICENSE_FILE), license);
  const real = readVfkitPin(repo);
  writeFileSync(join(root, VFKIT_PIN_FILE), JSON.stringify({
    ...real,
    binary: { ...real.binary, bytes: binary.length, sha256: sha256(binary) },
    licenseFile: { ...real.licenseFile, bytes: license.length, sha256: sha256(license) },
  }));
  const resources = join(root, "AgenC.app", "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  // The signature check needs a real Mach-O; the fake vfkit is checked by its bytes only.
  const verify = ({ projectRoot }) => ({ file: join(projectRoot, VFKIT_FILE), license: join(projectRoot, VFKIT_LICENSE_FILE) });
  return { root, resources, verify, program: built };
}

test("a Mac build gets the program and vfkit beside it, where the app looks for them", (t) => {
  const { root, resources, verify, program } = project(t);
  const staged = stageJobRoom({ projectRoot: root, resourcesDirectory: resources, platform: "darwin", arch: "arm64", verify });
  const dir = join(resources, "agenc-wallet");
  assert.equal(staged.directory, dir);
  assert.equal(staged.pin, "aarch64");
  assert.deepEqual(readFileSync(join(dir, "job-room.mjs")), program);
  assert.equal(readFileSync(join(dir, "vfkit"), "utf8"), "vfkit bytes");
  assert.equal(statSync(join(dir, "vfkit")).mode & 0o777, 0o755);
  assert.equal(readFileSync(join(dir, "vfkit-LICENSE.txt"), "utf8"), "Apache License");
  const record = JSON.parse(readFileSync(join(dir, "job-room.json"), "utf8"));
  assert.equal(record.program.sha256, sha256(program));
  assert.deepEqual(record.pin, {
    arch: "aarch64",
    manifestSha256: sha256(readFileSync(pinFile(root, "aarch64"))),
    kernelSha256: "a".repeat(64),
    rootfsSha256: "b".repeat(64),
  });
  assert.equal(record.vfkit.teamId, "HYSCB8KRL2");
  // No system files: they are fetched into the app's data when the person turns taking jobs on.
  assert.equal(existsSync(join(resources, "agenc-job-room")), false);
});

test("a Mac build without the program or with another vfkit stops", (t) => {
  const missing = project(t, { program: false });
  assert.throws(() => stageJobRoom({ projectRoot: missing.root, resourcesDirectory: missing.resources, platform: "darwin", arch: "arm64", verify: missing.verify }), /npm run job-room:prepare/);
  const other = project(t);
  writeFileSync(join(other.root, VFKIT_FILE), "other bytes");
  assert.throws(
    () => stageJobRoom({ projectRoot: other.root, resourcesDirectory: other.resources, platform: "darwin", arch: "arm64", verify: other.verify }),
    /not the pinned build/,
  );
  assert.throws(() => stageJobRoom({ projectRoot: other.root, resourcesDirectory: "relative", platform: "darwin", arch: "arm64", verify: other.verify }), /absolute/);
});

for (const platform of ["linux", "win32"]) {
  test(`${platform} stages the checked x64 program and its record`, (t) => {
    const { root, resources, program } = project(t);
    const stage = () => stageJobRoom({ projectRoot: root, resourcesDirectory: resources, platform, arch: "x64" });
    const staged = stage();
    assert.equal(staged.vfkit, null);
    assert.deepEqual(readdirSync(staged.directory).sort(), ["job-room.json", "job-room.mjs"]);
    assert.deepEqual(readFileSync(join(staged.directory, "job-room.mjs")), program);
    const record = JSON.parse(readFileSync(join(staged.directory, "job-room.json"), "utf8"));
    assert.deepEqual(record.program, { sha256: sha256(program), bytes: program.length });
    assert.equal(record.pin.arch, "x86_64");
    assert.equal(record.codexPlanPaidJobs, true);
    writeFileSync(join(root, JOB_ROOM_PROGRAM), "changed");
    assert.throws(stage, /not the program its build record describes/);
    rmSync(join(root, JOB_ROOM_PROGRAM));
    assert.throws(stage, /npm run build:job-room/);
  });
}

test("NSIS has no direct copy of the room program", () => {
  assert.doesNotMatch(readFileSync(join(repo, "electron-builder.yml"), "utf8"), /vendor\/agenc-job-room|agenc-wallet\/job-room/);
});

test("a program without the pin for the build's computer is not shipped", (t) => {
  const stage = ({ root, resources, verify }, platform, arch) => () =>
    stageJobRoom({ projectRoot: root, resourcesDirectory: resources, platform, arch, verify });
  // No pin in the project for this computer.
  const noPin = project(t);
  rmSync(pinFile(noPin.root, "x86_64"));
  assert.throws(stage(noPin, "linux", "x64"), /^Error: no pin for x86_64 \(packaging\/job-room\/x86_64\/manifest\.json\)/);
  assert.equal(existsSync(join(noPin.resources, "agenc-wallet")), false);
  // The Apple silicon build still has its own.
  assert.equal(stage(noPin, "darwin", "arm64")().pin, "aarch64");
  // Built for Apple silicon only, so an Intel Mac or Linux build has no pin in the program.
  const oneArch = project(t, { arches: ["aarch64"] });
  assert.throws(stage(oneArch, "darwin", "x64"), /built without the pin for x86_64: build it again \("npm run job-room:prepare"\)/);
  assert.throws(stage(oneArch, "linux", "x64"), /built without the pin for x86_64: build it again \("npm run build:job-room"\)/);
  // The pin changed after the program was built.
  const changed = project(t);
  writeFileSync(pinFile(changed.root, "x86_64"), JSON.stringify({ ...roomPin("x86_64", "c"), version: 4 }));
  assert.throws(stage(changed, "linux", "x64"), /built from another pin for x86_64 than packaging\/job-room\/x86_64\/manifest\.json/);
  // A program its record does not describe, or one without a record.
  const edited = project(t);
  writeFileSync(join(edited.root, JOB_ROOM_PROGRAM), `${edited.program.toString("utf8")}// changed\n`);
  assert.throws(stage(edited, "linux", "x64"), /not the program its build record describes/);
  const noRecord = project(t);
  rmSync(recordFile(join(noRecord.root, JOB_ROOM_PROGRAM)));
  assert.throws(stage(noRecord, "linux", "x64"), /has no record of the pins it carries/);
  // A record that claims a pin the bytes do not hold.
  const claimed = project(t);
  const bare = Buffer.from("// the job room without its pins\n");
  writeFileSync(join(claimed.root, JOB_ROOM_PROGRAM), bare);
  const record = JSON.parse(readFileSync(recordFile(join(claimed.root, JOB_ROOM_PROGRAM)), "utf8"));
  writeFileSync(recordFile(join(claimed.root, JOB_ROOM_PROGRAM)), JSON.stringify({ ...record, program: { sha256: sha256(bare), bytes: bare.length } }));
  assert.throws(stage(claimed, "linux", "x64"), /does not hold the pin for x86_64 that its build record names/);
  // A processor the room is not built for.
  assert.throws(stage(project(t), "linux", "armv7l"), /not built for linux-armv7l/);
});

test("the packaging hook stages it before signing, before the Whisper step can end the hook, against the switch the packed app carries", () => {
  const hook = readFileSync(join(repo, "scripts", "electron-builder-after-pack.cjs"), "utf8");
  const staging = hook.indexOf("jobRoom.stageJobRoom({ projectRoot, resourcesDirectory: resourcesDirectory(context), platform, arch, appPlan })");
  assert.ok(staging > hook.indexOf("wallet.stageWalletService("));
  assert.ok(staging < hook.indexOf("if (!whisper.WHISPER_SOURCE.targets.includes(target))"));
  // The app's switch comes from inside its app.asar and is checked on every platform, before the room is staged.
  const checked = hook.indexOf("const appPlan = plan.checkPackedPlanSwitch(resourcesDirectory(context));");
  assert.ok(checked > 0 && checked < staging);
});

test("every Mac release target prepares the job room before it builds", () => {
  const scripts = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).scripts;
  assert.equal(scripts["job-room:prepare"], "node scripts/build-job-room.mjs && node scripts/fetch-vfkit.mjs");
  for (const name of ["dist:mac", "dist:mac:arm64"]) {
    assert.ok(scripts[name].indexOf("npm run job-room:prepare") < scripts[name].indexOf("electron-vite build"), name);
  }
});

test("the signed build leaves the signatures of vfkit and Tor alone, and nothing else", () => {
  const config = readFileSync(join(repo, "electron-builder.yml"), "utf8");
  const block = config.slice(config.indexOf("\nmac:\n"), config.indexOf("\ndmg:\n"));
  const ignored = [...block.matchAll(/^    - "(.+)"$/gm)].map((match) => match[1]);
  assert.deepEqual(ignored, ["/Contents/Resources/agenc-wallet/vfkit$", "/Contents/Resources/agenc-tor/"]);
  const rules = ignored.map((rule) => new RegExp(rule));
  const left = (file) => rules.some((rule) => rule.test(`/build/mac-arm64/AgenC.app/Contents/Resources/${file}`));
  for (const kept of ["agenc-wallet/vfkit", "agenc-tor/tor", "agenc-tor/libevent-2.1.7.dylib"]) assert.ok(left(kept), kept);
  for (const other of ["agenc-wallet/vfkit-LICENSE.txt", "agenc-wallet/job-room.mjs", "agenc-wallet/service.mjs", "agenc-messages/arc"]) assert.equal(left(other), false, other);
});

test("a program built with the ChatGPT plan off is staged only for a test build, beside an app built the same way", (t) => {
  // Packaging reads what the program and the app were compiled with, never its own environment: the variable that
  // switched the plan off may be gone by the time a build is packed.
  for (const platform of ["darwin", "linux", "win32"]) {
    const both = project(t, { planPaidJobs: false, appPlanPaidJobs: false });
    const stage = (allowPlan) => stageJobRoom({ projectRoot: both.root, resourcesDirectory: both.resources, platform, arch: "arm64", verify: both.verify, allowPlan });
    assert.throws(() => stage(false), /job room program was built with AGENC_CODEX_PLAN_PAID_JOBS=0|the app was built with AGENC_CODEX_PLAN_PAID_JOBS=0/, platform);
    assert.equal(existsSync(join(both.resources, "agenc-wallet", "job-room.mjs")), false, platform);
    const staged = stage(true);
    assert.equal(JSON.parse(readFileSync(join(staged.directory, "job-room.json"), "utf8")).codexPlanPaidJobs, false, platform);
    // The default reads this environment's test-build switch, never the plan's own variable.
    const saved = { allow: process.env.AGENC_ALLOW_NON_MAIN_BUILD, plan: process.env.AGENC_CODEX_PLAN_PAID_JOBS };
    delete process.env.AGENC_ALLOW_NON_MAIN_BUILD;
    process.env.AGENC_CODEX_PLAN_PAID_JOBS = "0";
    try {
      assert.throws(() => stageJobRoom({ projectRoot: both.root, resourcesDirectory: both.resources, platform, arch: "arm64", verify: both.verify }), /AGENC_CODEX_PLAN_PAID_JOBS=0/);
    } finally {
      if (saved.allow !== undefined) process.env.AGENC_ALLOW_NON_MAIN_BUILD = saved.allow;
      if (saved.plan === undefined) delete process.env.AGENC_CODEX_PLAN_PAID_JOBS;
      else process.env.AGENC_CODEX_PLAN_PAID_JOBS = saved.plan;
    }
  }
  const on = project(t);
  const staged = stageJobRoom({ projectRoot: on.root, resourcesDirectory: on.resources, platform: "linux", arch: "x64", verify: on.verify, allowPlan: false });
  assert.equal(JSON.parse(readFileSync(join(staged.directory, "job-room.json"), "utf8")).codexPlanPaidJobs, true);
});

test("a program and an app built with different switches are never staged together, nor a program whose record does not say", (t) => {
  for (const [planPaidJobs, appPlanPaidJobs] of [[true, false], [false, true]]) {
    const mixed = project(t, { planPaidJobs, appPlanPaidJobs });
    for (const platform of ["linux", "win32"]) {
      assert.throws(() => stageJobRoom({ projectRoot: mixed.root, resourcesDirectory: mixed.resources, platform, arch: "x64", allowPlan: true }),
        /build both again with the same AGENC_CODEX_PLAN_PAID_JOBS/);
    }
  }
  const older = project(t);
  const recordPath = recordFile(join(older.root, JOB_ROOM_PROGRAM));
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  delete record.codexPlanPaidJobs;
  writeFileSync(recordPath, JSON.stringify(record));
  assert.throws(() => stageJobRoom({ projectRoot: older.root, resourcesDirectory: older.resources, platform: "linux", arch: "x64", verify: older.verify }),
    /does not say whether it takes ChatGPT plan jobs/);
  // An app with no record of its own switch is not packed with a program either.
  const noApp = project(t);
  rmSync(join(noApp.root, APP_SWITCHES_PATH));
  assert.throws(() => stageJobRoom({ projectRoot: noApp.root, resourcesDirectory: noApp.resources, platform: "linux", arch: "x64", verify: noApp.verify }),
    /build-switches\.json is missing/);
});
