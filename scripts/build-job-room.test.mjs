import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildJobRoom, pinFrom, PROGRAM, readPins, recordFile } from "./build-job-room.mjs";
import { stageJobRoom } from "./stage-job-room.mjs";
import { APP_SWITCHES_FILE, appSwitchesRecord, planPaidJobsOn } from "./plan-paid-jobs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const entry = (file, fill) => ({ file, bytes: 10, sha256: fill.repeat(64) });
const manifest = (arch) => ({ version: 3, arch, kernel: entry("Image", "a"), rootfs: entry("rootfs.squashfs", "b"), package: "linux-image", base: "debian" });

function tempProject(t, arches) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-job-room-pins-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const arch of arches) {
    mkdirSync(join(root, "packaging", "job-room", arch), { recursive: true });
    writeFileSync(join(root, "packaging", "job-room", arch, "manifest.json"), JSON.stringify(manifest(arch)));
  }
  return root;
}

test("a pin keeps the fields the room trusts and nothing else", () => {
  assert.deepEqual(pinFrom(manifest("aarch64"), "aarch64"), {
    version: 3,
    arch: "aarch64",
    kernel: entry("Image", "a"),
    rootfs: entry("rootfs.squashfs", "b"),
  });
});

test("a pin for another computer, or one that does not name its files exactly, is refused", () => {
  assert.throws(() => pinFrom(manifest("x86_64"), "aarch64"), /not a list of system files for aarch64/);
  assert.throws(() => pinFrom({ ...manifest("aarch64"), kernel: { ...entry("Image", "a"), sha256: "abc" } }, "aarch64"), /does not describe the kernel/);
  assert.throws(() => pinFrom({ ...manifest("aarch64"), rootfs: { ...entry("../rootfs", "b") } }, "aarch64"), /does not describe the system image/);
});

test("every missing pin is named before anything is built", (t) => {
  assert.throws(() => readPins(tempProject(t, [])), (error) => {
    assert.match(error.message, /no pin for aarch64 \(packaging\/job-room\/aarch64\/manifest\.json\) and x86_64 \(packaging\/job-room\/x86_64\/manifest\.json\)/);
    return true;
  });
  const one = tempProject(t, ["aarch64"]);
  assert.throws(() => readPins(one), (error) => {
    assert.match(error.message, /^no pin for x86_64 /);
    assert.doesNotMatch(error.message, /aarch64/);
    return true;
  });
  // A build for one kind of computer needs only its pin, and says which file it came from.
  const { pins, sources } = readPins(one, ["aarch64"]);
  assert.deepEqual(Object.keys(pins), ["aarch64"]);
  assert.equal(sources.aarch64, sha256(readFileSync(join(one, "packaging", "job-room", "aarch64", "manifest.json"))));
});

test("the build command fails, naming each missing pin, and writes nothing", (t) => {
  // The command as it lies in a project without the x86_64 pin.
  const root = tempProject(t, ["aarch64"]);
  mkdirSync(join(root, "scripts"));
  for (const script of ["build-job-room.mjs", "plan-paid-jobs.mjs"]) copyFileSync(join(repo, "scripts", script), join(root, "scripts", script));
  const run = spawnSync(process.execPath, [join(root, "scripts", "build-job-room.mjs")], { encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /^build-job-room: no pin for x86_64 \(packaging\/job-room\/x86_64\/manifest\.json\)/);
  assert.equal(existsSync(join(root, PROGRAM)), false);
  // A kind of computer the room is not built for is refused the same way.
  const other = spawnSync(process.execPath, [join(repo, "scripts", "build-job-room.mjs"), "--arch", "riscv64", "--out", join(root, "x.mjs")], { encoding: "utf8" });
  assert.equal(other.status, 1, other.stderr);
  assert.match(other.stderr, /riscv64 is not a kind of computer the job room is built for/);
  assert.equal(existsSync(join(root, "x.mjs")), false);
});

test("the built program carries every pin, says so beside it, and packaging takes it", async (t) => {
  // This repository's sources and its own pins, built into a project of the test's own.
  const root = tempProject(t, []);
  symlinkSync(join(repo, "src"), join(root, "src"));
  for (const arch of ["aarch64", "x86_64"]) {
    mkdirSync(join(root, "packaging", "job-room", arch), { recursive: true });
    copyFileSync(join(repo, "packaging", "job-room", arch, "manifest.json"), join(root, "packaging", "job-room", arch, "manifest.json"));
  }
  mkdirSync(join(root, "vendor"));
  const { outfile, record } = await buildJobRoom({ projectRoot: root, outfile: join(root, PROGRAM) });
  const program = readFileSync(outfile);
  assert.deepEqual(JSON.parse(readFileSync(recordFile(outfile), "utf8")), record);
  assert.equal(record.program.sha256, sha256(program));
  for (const arch of ["aarch64", "x86_64"]) {
    const pin = JSON.parse(readFileSync(join(root, "packaging", "job-room", arch, "manifest.json"), "utf8"));
    assert.equal(record.pins[arch].manifestSha256, sha256(readFileSync(join(root, "packaging", "job-room", arch, "manifest.json"))));
    assert.ok(program.includes(`"${pin.kernel.sha256}"`), `${arch} kernel`);
    assert.ok(program.includes(`"${pin.rootfs.sha256}"`), `${arch} system image`);
  }
  const planOn = planPaidJobsOn();
  assert.equal(record.codexPlanPaidJobs, planOn);
  for (const target of ["main", "renderer"]) {
    mkdirSync(join(root, "out", target), { recursive: true });
    writeFileSync(join(root, "out", target, APP_SWITCHES_FILE), appSwitchesRecord(planOn));
  }
  const resources = join(root, "linux-unpacked", "resources");
  mkdirSync(resources, { recursive: true });
  const staged = stageJobRoom({ projectRoot: root, resourcesDirectory: resources, platform: "linux", arch: "x64", allowPlan: !planOn });
  assert.equal(staged.pin, "x86_64");
  assert.deepEqual(readFileSync(join(resources, "agenc-wallet", "job-room.mjs")), program);
  assert.equal(JSON.parse(readFileSync(join(resources, "agenc-wallet", "job-room.json"), "utf8")).pin.manifestSha256, record.pins.x86_64.manifestSha256);
});

test("the record describes the bytes this build made, and those are the bytes it writes, whatever another build writes meanwhile", async (t) => {
  const root = tempProject(t, ["aarch64"]);
  const outfile = join(root, "vendor", "agenc-job-room.mjs");
  mkdirSync(dirname(outfile));
  const own = Buffer.from("// this build's program\n");
  // Another build with the other switch finishes in between: it writes its own program where this one writes.
  const build = async (options) => {
    writeFileSync(options.outfile, "// another build's program\n");
    return options.write === false ? { outputFiles: [{ path: options.outfile, contents: new Uint8Array(own) }] } : {};
  };
  const { record } = await buildJobRoom({ projectRoot: root, arches: ["aarch64"], outfile, build });
  assert.deepEqual(readFileSync(outfile), own);
  assert.equal(record.program.sha256, sha256(own));
  assert.equal(record.program.bytes, own.length);
  assert.deepEqual(JSON.parse(readFileSync(recordFile(outfile), "utf8")), record);
  // A build that hands back no program, or more than one, writes nothing.
  rmSync(outfile);
  await assert.rejects(buildJobRoom({ projectRoot: root, arches: ["aarch64"], outfile: join(root, "vendor", "none.mjs"), build: async () => ({ outputFiles: [] }) }), /made 0 files/);
  assert.equal(existsSync(join(root, "vendor", "none.mjs")), false);
});

test("the build makes the folder it writes into, as a fresh checkout has no vendor/", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-job-room-fresh-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outfile = join(root, "fresh", "vendor", "agenc-job-room.mjs");
  const { record } = await buildJobRoom({ projectRoot: repo, outfile });
  assert.equal(record.program.sha256, sha256(readFileSync(outfile)));
  assert.deepEqual(JSON.parse(readFileSync(recordFile(outfile), "utf8")), record);
});

test("the program carries the ChatGPT plan's switch as the build's environment sets it, and on without it", async (t) => {
  // AGENC_CODEX_PLAN_PAID_JOBS=0 is a throwaway test build's (scripts/plan-paid-jobs.mjs); a release refuses it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-job-room-plan-")));
  const saved = process.env.AGENC_CODEX_PLAN_PAID_JOBS;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env.AGENC_CODEX_PLAN_PAID_JOBS;
    else process.env.AGENC_CODEX_PLAN_PAID_JOBS = saved;
  });
  for (const [value, on] of [[undefined, "true"], ["0", "false"], ["1", "true"], ["", "true"], ["false", "true"]]) {
    if (value === undefined) delete process.env.AGENC_CODEX_PLAN_PAID_JOBS;
    else process.env.AGENC_CODEX_PLAN_PAID_JOBS = value;
    const { outfile, record } = await buildJobRoom({ projectRoot: repo, outfile: join(root, "room.mjs") });
    const program = readFileSync(outfile, "utf8");
    assert.doesNotMatch(program, /__AGENC_CODEX_PLAN_PAID_JOBS__/);
    assert.equal(/CODEX_PLAN_PAID_JOBS = true \? (true|false) : true;/.exec(program)?.[1], on, String(value));
    // Its record says the same, for packaging to read instead of its own environment.
    assert.equal(record.codexPlanPaidJobs, on === "true", String(value));
    assert.equal(JSON.parse(readFileSync(join(root, "room.json"), "utf8")).codexPlanPaidJobs, on === "true", String(value));
  }
});
