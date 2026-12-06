// Whether the ChatGPT plan (Codex login) takes paid jobs in this build: on, as every release has it from 0.1.25, unless
// a throwaway test build sets AGENC_CODEX_PLAN_PAID_JOBS=0 in its environment. Every bundle that reads
// `CODEX_PLAN_PAID_JOBS` (src/shared/paidAgent.ts) takes it from here as `__AGENC_CODEX_PLAN_PAID_JOBS__`: the job room
// program (scripts/build-job-room.mjs), the app's main, preload and renderer (electron.vite.config.ts), the offline
// catalog of the Market tools (scripts/update-market-tool-catalog.mjs) and the tests (vitest.config.ts).
//
// Packaging compares the main and renderer records, the generated Market catalog and the staged job room.
// A plan-off build requires AGENC_ALLOW_NON_MAIN_BUILD=1. The installed bridge catalog must match the
// digest in app.asar even in a throwaway build.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, normalize } from "node:path";

export const PLAN_PAID_JOBS_ENV = "AGENC_CODEX_PLAN_PAID_JOBS";
/** The escape hatch for a throwaway build (scripts/assert-release-source.mjs). */
const TEST_BUILD_ENV = "AGENC_ALLOW_NON_MAIN_BUILD";

/** True unless `env` switches the plan off, with exactly "0": unset, empty or any other value leaves it on. */
export function planPaidJobsOn(env = process.env) {
  return env[PLAN_PAID_JOBS_ENV] !== "0";
}

/** CDP is an explicit build-time option for throwaway packages. */
export function testCdpEnabled(env = process.env) {
  if (env.AGENC_TEST_CDP !== "1") return false;
  if (env[TEST_BUILD_ENV] !== "1") throw new Error("CDP requires a throwaway test build.");
  return true;
}

/** The define a bundle takes for a switch that is `on`. */
export function planDefine(on) {
  return { __AGENC_CODEX_PLAN_PAID_JOBS__: JSON.stringify(on === true) };
}

/** The define a bundle takes for `CODEX_PLAN_PAID_JOBS`, as `env` sets it. */
export function planPaidJobsDefine(env = process.env) {
  return planDefine(planPaidJobsOn(env));
}

/** Main and renderer each emit this file into their own bundle. */
export const APP_SWITCHES_FILE = "build-switches.json";
export const APP_SWITCHES_PATH = `out/main/${APP_SWITCHES_FILE}`;

/** The app's record for a build whose plan switch is `on`. */
export function appSwitchesRecord(on, testCdp = false, testBuild = false) {
  return `${JSON.stringify({ schemaVersion: 1, codexPlanPaidJobs: on === true, testCdp, ...(testBuild && { testBuild: true }) }, null, 2)}\n`;
}

/** Capture the same switch used for this target's compiler define. */
export function buildSwitchesRecord(on, testCdp = false) {
  const source = appSwitchesRecord(on, testCdp, process.env[TEST_BUILD_ENV] === "1");
  return {
    name: "agenc:build-switches",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: APP_SWITCHES_FILE, source });
    },
  };
}

function recordedSwitch(read, path, prefix, allowTest) {
  const where = prefix + path;
  let record;
  try {
    record = JSON.parse(read(path));
  } catch {
    throw new Error(`${where} is missing or unreadable, so it is not known whether the app takes ChatGPT plan jobs: build the app again ("electron-vite build")`);
  }
  if (record === null || typeof record !== "object" || record.schemaVersion !== 1 || typeof record.codexPlanPaidJobs !== "boolean") {
    throw new Error(`${where} does not say whether the app takes ChatGPT plan jobs: build the app again ("electron-vite build")`);
  }
  if (typeof record.testCdp !== "boolean") throw new Error(`${where} has no CDP build setting. Build the app again.`);
  if (record.testCdp && !allowTest) throw new Error("A release cannot package a CDP test build.");
  if (record.testBuild !== undefined && typeof record.testBuild !== "boolean") throw new Error(`${where} has an invalid test build setting.`);
  if (record.testBuild && !allowTest) throw new Error("A release cannot package a throwaway build.");
  return record;
}

function appSwitch(read, prefix = "", allowTest = process.env[TEST_BUILD_ENV] === "1") {
  const rendererPath = `out/renderer/${APP_SWITCHES_FILE}`;
  const main = recordedSwitch(read, APP_SWITCHES_PATH, prefix, allowTest);
  const renderer = recordedSwitch(read, rendererPath, prefix, allowTest);
  if (Boolean(main.testBuild) !== Boolean(renderer.testBuild)) throw new Error("The main and renderer test build settings differ.");
  if (main.testCdp !== renderer.testCdp) throw new Error("The main and renderer CDP build settings differ.");
  if (main.codexPlanPaidJobs !== renderer.codexPlanPaidJobs) {
    throw new Error(`main and renderer were built with different ${PLAN_PAID_JOBS_ENV} switches. Build the app again.`);
  }
  return main.codexPlanPaidJobs;
}

export function appPlanPaidJobs(projectRoot) {
  return appSwitch(path => readFileSync(join(projectRoot, path), "utf8"));
}

function packedAppReader(resourcesDirectory) {
  const archive = join(resourcesDirectory, "app.asar");
  if (!existsSync(archive)) return path => readFileSync(join(resourcesDirectory, "app", path));
  const asar = createRequire(import.meta.url)("@electron/asar");
  // Another builder invocation may have replaced the archive at the same path.
  asar.uncache(archive);
  return path => asar.extractFile(archive, normalize(path));
}

export function packedAppPlanPaidJobs(resourcesDirectory) {
  return appSwitch(packedAppReader(resourcesDirectory), "the packed app's ");
}

/** Release selection always checks the installed bytes, even in a test-build shell. */
export function assertReleaseAppSwitches(resourcesDirectory) {
  const app = appSwitch(packedAppReader(resourcesDirectory), "the packed app's ", false);
  assertPackagedPlanSwitch({ app, allow: false });
}

const said = (on) => (on ? "on" : "off");

export const PACKED_CATALOG_PATH = "outside-agents/market-tools.json";
export const CATALOG_PATH = `out/main/${PACKED_CATALOG_PATH}`;

/** Read the switch from the catalog bytes being checked. */
export function catalogPlanPaidJobs(path, bytes) {
  const remake = `build the app again ("electron-vite build")`;
  let catalog;
  try {
    catalog = JSON.parse(bytes ?? readFileSync(path));
  } catch {
    throw new Error(`${path} is missing or unreadable: ${remake}`);
  }
  if (catalog === null || typeof catalog !== "object" || typeof catalog.codexPlanPaidJobs !== "boolean") {
    throw new Error(`${path} does not say whether it offers the ChatGPT plan for paid jobs: ${remake}`);
  }
  return catalog.codexPlanPaidJobs;
}

/**
 * The offline catalog tells outside agents whether the plan takes paid jobs, so it ships only beside an app built with
 * the same switch: the off wording only in an off build, the plan offered only where the app takes it.
 */
export function assertCatalogPlanSwitch({ app, catalog }) {
  if (app !== catalog) {
    throw new Error(`the Market tools' offline catalog (${PACKED_CATALOG_PATH}) was made with the ChatGPT plan ${said(catalog)} for paid jobs ` +
      `and the app with it ${said(app)}: make it again with the same ${PLAN_PAID_JOBS_ENV} ("electron-vite build")`);
  }
}

/** Verify the switch records and the catalog at their final installed paths. */
export function checkPackedPlanSwitch(resourcesDirectory) {
  const read = packedAppReader(resourcesDirectory);
  const app = appSwitch(read, "the packed app's ");
  assertPackagedPlanSwitch({ app });
  const path = join(resourcesDirectory, PACKED_CATALOG_PATH);
  const catalog = readFileSync(path);
  assertCatalogPlanSwitch({ app, catalog: catalogPlanPaidJobs(path, catalog) });
  if (createHash("sha256").update(catalog).digest("hex") !== read("out/main/market-tools.sha256").toString("utf8")) {
    throw new Error("the installed Market catalog differs from the digest in the packed app");
  }
  return app;
}

/**
 * Packaging's check of the switch the artifacts were compiled with, never the environment packaging runs in: `app` is
 * the app's (`appPlanPaidJobs`), `room` the job room program's (its build record), undefined when this step has none.
 * One built with the plan off is packaged only for a throwaway test build (`allow`); an app and a room program built
 * with different switches never.
 */
export function assertPackagedPlanSwitch({ app, room, allow = process.env[TEST_BUILD_ENV] === "1" }) {
  if (app !== undefined && room !== undefined && app !== room) {
    throw new Error(`the app was built with the ChatGPT plan ${said(app)} for paid jobs and the job room program with it ${said(room)}: ` +
      `build both again with the same ${PLAN_PAID_JOBS_ENV}`);
  }
  if ((app === false || room === false) && !allow) {
    throw new Error(`the ${app === false ? "app" : "job room program"} was built with ${PLAN_PAID_JOBS_ENV}=0 (the ChatGPT plan off for paid jobs), ` +
      `which a release keeps on: build it again without it, or set ${TEST_BUILD_ENV}=1 for a throwaway test build`);
  }
}
