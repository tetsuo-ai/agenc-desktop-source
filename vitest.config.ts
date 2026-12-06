import { defineConfig } from "vitest/config";
import { planPaidJobsDefine } from "./scripts/plan-paid-jobs.mjs";

export default defineConfig({
  // The ChatGPT plan's switch as a build sets it (src/shared/paidAgent.ts): on, unless AGENC_CODEX_PLAN_PAID_JOBS=0.
  define: planPaidJobsDefine(),
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
    // Isolated profiles do not isolate the native macOS focus/compositor or
    // animation frame budget. Do not run Electron UI harnesses concurrently.
    fileParallelism: false,
  },
});
