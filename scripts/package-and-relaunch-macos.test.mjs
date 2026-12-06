import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createAppPromotion,
  defaultMacAppPath,
  executableMarker,
  findSingleStagedApp,
  parseLsofTextPaths,
  parsePackageRelaunchArguments,
  parseProcessListing,
  runPackageRelaunchWorkflow,
} from "./macos-package-relaunch-lib.mjs";

test("parses package options separately from app arguments", () => {
  assert.deepEqual(
    parsePackageRelaunchArguments([
      "--arch",
      "arm64",
      "--target",
      "/tmp/Test.app",
      "--keep-staging",
      "--app-args",
      "--user-data-dir=/tmp/profile",
      "--use-mock-keychain",
    ], {}),
    {
      arch: "arm64",
      target: "/tmp/Test.app",
      keepStaging: true,
      adhocSign: false,
      appArguments: ["--user-data-dir=/tmp/profile", "--use-mock-keychain"],
    },
  );
});

test("enables ad-hoc signing explicitly or when identity discovery is disabled", () => {
  assert.equal(parsePackageRelaunchArguments(["--adhoc-sign"], {}).adhocSign, true);
  assert.equal(
    parsePackageRelaunchArguments([], { CSC_IDENTITY_AUTO_DISCOVERY: "false" }).adhocSign,
    true,
  );
});

test("signs only after packaging and before staged verification", async () => {
  const calls = [];
  const result = await runPackageRelaunchWorkflow({
    buildRenderer() { calls.push("build"); },
    packageApp() { calls.push("package"); },
    locateStagedApp() { calls.push("locate"); return "/stage/AgenC.app"; },
    signStagedApp() { calls.push("sign"); },
    verifyStagedApp() { calls.push("verify"); },
    stopTargetApp() { calls.push("stop"); return [42]; },
    promoteStagedApp() {
      calls.push("promote");
      return {
        commit() { calls.push("commit"); },
        rollback() { calls.push("rollback"); },
      };
    },
    launchTargetApp() { calls.push("launch"); return 84; },
  });
  assert.deepEqual(calls, [
    "build",
    "package",
    "locate",
    "sign",
    "verify",
    "stop",
    "promote",
    "launch",
    "commit",
  ]);
  assert.equal(result.launchedPid, 84);
});

test("a signing failure prevents verification, process stop and promotion", async () => {
  const calls = [];
  await assert.rejects(runPackageRelaunchWorkflow({
    buildRenderer() { calls.push("build"); },
    packageApp() { calls.push("package"); },
    locateStagedApp() { calls.push("locate"); return "/stage/AgenC.app"; },
    signStagedApp() { calls.push("sign"); throw new Error("codesign failed"); },
    verifyStagedApp() { calls.push("verify"); },
    stopTargetApp() { calls.push("stop"); },
    promoteStagedApp() { calls.push("promote"); },
    launchTargetApp() { calls.push("launch"); },
  }), /codesign failed/);
  assert.deepEqual(calls, ["build", "package", "locate", "sign"]);
});

test("uses electron-builder's stable output path for each architecture", () => {
  assert.equal(defaultMacAppPath("/repo", "arm64"), "/repo/dist/mac-arm64/AgenC.app");
  assert.equal(defaultMacAppPath("/repo", "x64"), "/repo/dist/mac/AgenC.app");
});

test("finds exactly one completed app in a staged builder output", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agenc-staged-app-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "mac-arm64", "AgenC.app");
  mkdirSync(app, { recursive: true });
  assert.equal(findSingleStagedApp(root), app);
});

test("parses process and lsof output without trusting a command-line match", () => {
  assert.deepEqual(
    parseProcessListing("  42 /other/AgenC.app/Contents/MacOS/AgenC\n 105 relative command --flag\n"),
    [
      { pid: 42, command: "/other/AgenC.app/Contents/MacOS/AgenC" },
      { pid: 105, command: "relative command --flag" },
    ],
  );
  assert.deepEqual(
    parseLsofTextPaths("p42\nftxt\nn/exact/AgenC.app/Contents/MacOS/AgenC\nftxt\nn/a/library\n"),
    ["/exact/AgenC.app/Contents/MacOS/AgenC", "/a/library"],
  );
  assert.equal(
    executableMarker("/repo/dist/mac-arm64/AgenC.app"),
    "AgenC.app/Contents/MacOS/AgenC",
  );
});

test("promotes a complete app by rename and retains the previous app until commit", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agenc-app-promotion-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "stable", "AgenC.app");
  const staged = join(root, "stage", "AgenC.app");
  mkdirSync(target, { recursive: true });
  mkdirSync(staged, { recursive: true });
  writeFileSync(join(target, "version"), "old");
  writeFileSync(join(staged, "version"), "new");

  const promotion = createAppPromotion(staged, target, { suffix: "test" });
  assert.equal(readFileSync(join(target, "version"), "utf8"), "new");
  assert.equal(readFileSync(join(promotion.backup, "version"), "utf8"), "old");
  promotion.commit();
  assert.throws(() => readFileSync(join(promotion.backup, "version")));
});

test("restores the previous app when launch rollback is requested", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agenc-app-rollback-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "stable", "AgenC.app");
  const staged = join(root, "stage", "AgenC.app");
  mkdirSync(target, { recursive: true });
  mkdirSync(staged, { recursive: true });
  writeFileSync(join(target, "version"), "old");
  writeFileSync(join(staged, "version"), "new");

  const promotion = createAppPromotion(staged, target, { suffix: "test" });
  promotion.rollback();
  assert.equal(readFileSync(join(target, "version"), "utf8"), "old");
  assert.equal(readFileSync(join(staged, "version"), "utf8"), "new");
});

test("restores the previous app if promotion of the staged bundle fails", (context) => {
  const root = mkdtempSync(join(tmpdir(), "agenc-app-failed-promotion-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "stable", "AgenC.app");
  const staged = join(root, "stage", "AgenC.app");
  mkdirSync(target, { recursive: true });
  mkdirSync(staged, { recursive: true });
  writeFileSync(join(target, "version"), "old");
  writeFileSync(join(staged, "version"), "new");
  let calls = 0;

  assert.throws(() => createAppPromotion(staged, target, {
    suffix: "test",
    rename(source, destination) {
      calls += 1;
      if (calls === 2) throw new Error("simulated promotion failure");
      renameSync(source, destination);
    },
  }), /simulated promotion failure/);
  assert.equal(readFileSync(join(target, "version"), "utf8"), "old");
  assert.equal(readFileSync(join(staged, "version"), "utf8"), "new");
});
