import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { waitUntilQuiet } from "../src/main/macRelaunchHelper.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The inspector is macOS code (libproc). Here its source is built on this machine against a small stand-in
// for libproc that answers from a table, so the skip rules for processes that cannot be inspected are run.
const SHIM_HEADER = `#pragma once
#include <sys/types.h>
#define PROC_PIDPATHINFO_MAXSIZE 4096
#define PROC_ALL_PIDS 1
#define RENAME_SWAP 2
int proc_pidpath(int pid, void *buffer, unsigned size);
int proc_listpids(unsigned type, unsigned info, void *buffer, int size);
int renamex_np(const char *from, const char *to, unsigned flags);
`;
const SHIM_SOURCE = `#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
// Table file from FAKE_PROCS: "pid path" or "pid !ERRNAME".
static int lookup(int pid, char *out, size_t size) {
    FILE *file = fopen(getenv("FAKE_PROCS"), "r");
    char line[8192];
    while (file && fgets(line, sizeof line, file)) {
        int id; char rest[8000];
        if (sscanf(line, "%d %7999[^\\n]", &id, rest) != 2 || id != pid) continue;
        fclose(file);
        if (rest[0] == '!') {
            errno = !strcmp(rest, "!ENOENT") ? ENOENT : !strcmp(rest, "!ESRCH") ? ESRCH
                  : !strcmp(rest, "!EPERM") ? EPERM : EIO;
            return -1;
        }
        snprintf(out, size, "%s", rest);
        return 1;
    }
    if (file) fclose(file);
    errno = ESRCH;
    return -1;
}
int proc_pidpath(int pid, void *buffer, unsigned size) { return lookup(pid, buffer, size); }
int proc_listpids(unsigned type, unsigned info, void *buffer, int size) {
    FILE *file = fopen(getenv("FAKE_PROCS"), "r");
    char line[8192];
    int count = 0;
    while (file && fgets(line, sizeof line, file)) {
        int id;
        if (sscanf(line, "%d", &id) != 1) continue;
        if (buffer && (count + 1) * (int)sizeof(int) <= size) ((int *)buffer)[count] = id;
        count++;
    }
    if (file) fclose(file);
    return count * (int)sizeof(int);
}
int renamex_np(const char *from, const char *to, unsigned flags) { return -1; }
`;

function build(dir) {
  mkdirSync(join(dir, "inc"), { recursive: true });
  writeFileSync(join(dir, "inc", "libproc.h"), SHIM_HEADER);
  writeFileSync(join(dir, "shim.c"), SHIM_SOURCE);
  const out = join(dir, "inspector");
  const built = spawnSync("cc", ["-I", join(dir, "inc"), join(repo, "packaging/macos/bundle-processes.c"),
    join(dir, "shim.c"), "-o", out], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  return out;
}

function run(inspector, table, args) {
  const dir = mkdtempSync(join(tmpdir(), "bp-table-"));
  const file = join(dir, "procs");
  writeFileSync(file, table);
  try {
    return spawnSync(inspector, args, { encoding: "utf8", env: { FAKE_PROCS: file } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const compiler = spawnSync("cc", ["--version"]).status === 0;
// On macOS the libproc stand-in cannot replace the real library, so these two run on Linux only; the Mac lab covers real libproc.
const standIn = compiler && process.platform !== "darwin" ? false : process.platform === "darwin" ? "libproc cannot be replaced on macOS; the lab run covers the real one" : !compiler;

test("bundle-processes skips processes it cannot inspect and still lists the ones in the bundle", { skip: standIn }, () => {
  const dir = mkdtempSync(join(tmpdir(), "bp-build-"));
  try {
    const inspector = build(dir);
    const bundle = join(dir, "AgenC.app");
    mkdirSync(bundle);
    const table = [
      `101 ${bundle}/Contents/MacOS/AgenC`,
      "62310 !ENOENT",
      "62311 !ESRCH",
      "62312 !EPERM",
      "62313 /usr/bin/other",
      `102 ${bundle}/Contents/Frameworks/Helper`,
    ].join("\n") + "\n";
    const all = run(inspector, table, ["all", bundle]);
    assert.equal(all.status, 0, all.stderr);
    assert.deepEqual(all.stdout.trim().split("\n"), ["101", "102"]);
    for (const pid of ["62310", "62311", "62312"]) {
      const one = run(inspector, table, [pid, bundle]);
      assert.equal(one.status, 0, `${pid}: ${one.stderr}`);
      assert.equal(one.stdout, "");
    }
    // An error that is not one of those still fails the scan: an incomplete list must not pass as empty.
    const broken = run(inspector, table + "62314 !EIO\n", ["all", bundle]);
    assert.notEqual(broken.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bundle-processes --path prints the kernel path of one process and leaves the other modes alone", { skip: standIn }, () => {
  const dir = mkdtempSync(join(tmpdir(), "bp-build-"));
  try {
    const inspector = build(dir);
    const bundle = join(dir, "AgenC.app");
    mkdirSync(bundle);
    const table = `101 ${bundle}/Contents/MacOS/AgenC\n62310 !ESRCH\n`;
    const path = run(inspector, table, ["--path", "101"]);
    assert.equal(path.status, 0, path.stderr);
    assert.equal(path.stdout, `${bundle}/Contents/MacOS/AgenC\n`);
    for (const args of [["--path", "62310"], ["--path", "999"], ["--path", "0"], ["--path", "1x"]]) {
      const missing = run(inspector, table, args);
      assert.equal(missing.status, 1, args.join(" "));
      assert.equal(missing.stdout, "");
    }
    // The existing selector and listing still print only pids.
    const listed = run(inspector, table, ["all", bundle]);
    assert.equal(listed.stdout, "101\n");
    assert.equal(run(inspector, table, ["101", bundle]).stdout, "101\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second launch that ends during the wait lets the swap go on", async () => {
  let busy = 3;
  let pauses = 0;
  const quiet = await waitUntilQuiet(() => busy-- <= 0, { waitMs: 10_000, everyMs: 500, pause: async () => { pauses++; } });
  assert.equal(quiet, true);
  assert.equal(pauses, 3);
});

test("a second launch that stays gives up after the wait, with one last check", async () => {
  let checks = 0;
  let pauses = 0;
  const quiet = await waitUntilQuiet(() => { checks++; return false; }, { waitMs: 2_000, everyMs: 500, pause: async () => { pauses++; } });
  assert.equal(quiet, false);
  assert.equal(pauses, 4);
  assert.equal(checks, 6);
  // The launch that ends at the deadline still counts as quiet.
  let calls = 0;
  assert.equal(await waitUntilQuiet(() => ++calls > 5, { waitMs: 2_000, everyMs: 500, pause: async () => {} }), true);
});
