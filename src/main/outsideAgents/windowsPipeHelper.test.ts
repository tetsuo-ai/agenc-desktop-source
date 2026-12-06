// An AppContainer chat's Market pipe comes from the precompiled helper. When it
// is missing or stops before it is ready, the person reads one plain sentence
// that says what still works, never a PowerShell or compiler error.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PIPE_HELPER_FAILED, windowsBridge, windowsPipeHelper } from "./windowsHarness.js";
import type { MarketOnlyBindingHandle } from "../browserMcp.js";

const binding = { token: "t".repeat(64), socketPath: "/nowhere.sock", revoke: () => undefined } as unknown as MarketOnlyBindingHandle;
const saved = process.env.AGENC_MARKET_PIPE_HELPER;
afterEach(() => {
  if (saved === undefined) delete process.env.AGENC_MARKET_PIPE_HELPER;
  else process.env.AGENC_MARKET_PIPE_HELPER = saved;
});

describe.skipIf(process.platform === "win32")("the Windows pipe helper", () => {
  it("is found beside the AppContainer launcher in a checkout", () => {
    expect(windowsPipeHelper()).toMatch(/packaging[\\/]windows-market[\\/]market-pipe\.exe$/);
  });

  it("says plainly what still works when it is missing", async () => {
    process.env.AGENC_MARKET_PIPE_HELPER = join(mkdtempSync(join(tmpdir(), "oa-pipe-")), "market-pipe.exe");
    await expect(windowsBridge("C:\\project", "claude-code", binding, [])).rejects.toThrow(PIPE_HELPER_FAILED);
    expect(PIPE_HELPER_FAILED).toBe(
      "This agent cannot open on this PC because the Windows pipe helper did not start. AgenC chat and Market still work.",
    );
    expect(PIPE_HELPER_FAILED).not.toMatch(/\u2014/);
  });

  it("says the same when it stops before it is ready", async () => {
    const helper = join(mkdtempSync(join(tmpdir(), "oa-pipe-")), "helper.sh");
    writeFileSync(helper, "#!/bin/sh\nexit 77\n", { mode: 0o700 });
    process.env.AGENC_MARKET_PIPE_HELPER = helper;
    await expect(windowsBridge("C:\\project", "codex", binding, [])).rejects.toThrow(PIPE_HELPER_FAILED);
  });
});
