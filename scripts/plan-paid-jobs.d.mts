// Types for scripts/plan-paid-jobs.mjs, which electron.vite.config.ts and the tests import.
export const PLAN_PAID_JOBS_ENV: "AGENC_CODEX_PLAN_PAID_JOBS";
export function planPaidJobsOn(env?: Record<string, string | undefined>): boolean;
export function planPaidJobsDefine(env?: Record<string, string | undefined>): { __AGENC_CODEX_PLAN_PAID_JOBS__: string };
export function planDefine(on: boolean): { __AGENC_CODEX_PLAN_PAID_JOBS__: string };
export const APP_SWITCHES_FILE: "build-switches.json";
export const APP_SWITCHES_PATH: "out/main/build-switches.json";
export function testCdpEnabled(env?: Record<string, string | undefined>): boolean;
export function appSwitchesRecord(on: boolean, testCdp?: boolean, testBuild?: boolean): string;
/** A plugin for electron-vite's main and renderer builds (a Vite plugin object). */
export function buildSwitchesRecord(on: boolean, testCdp?: boolean): {
  name: string;
  apply: "build";
  generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): string }): void;
};
export function appPlanPaidJobs(projectRoot: string): boolean;
export function checkPackedPlanSwitch(resourcesDirectory: string): boolean;
export const PACKED_CATALOG_PATH: "outside-agents/market-tools.json";
export function assertReleaseAppSwitches(resourcesDirectory: string): void;
export function packedAppPlanPaidJobs(resourcesDirectory: string): boolean;
export function assertPackagedPlanSwitch(options: { app?: boolean; room?: boolean; allow?: boolean }): void;
export const CATALOG_PATH: "out/main/outside-agents/market-tools.json";
export function catalogPlanPaidJobs(path: string, bytes?: Buffer): boolean;
export function assertCatalogPlanSwitch(options: { app: boolean; catalog: boolean }): void;
