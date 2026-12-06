import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { DAEMON_EXIT_WAIT_MS, UPDATE_SHUTDOWN_DEADLINE_MS } from "../src/main/runtimeShutdown.js";

describe("how long Restart and install waits for the runtime to stop", () => {
  it("outlasts Core's own exit wait, with room for the shutdown request before it", () => {
    // Stopping asks Core to shut down, then waits up to DAEMON_EXIT_WAIT_MS for
    // it to exit. An install deadline at or under that wait failed with
    // "Runtime shutdown timed out" while Core was still exiting normally.
    expect(UPDATE_SHUTDOWN_DEADLINE_MS).toBeGreaterThan(DAEMON_EXIT_WAIT_MS);
    expect(UPDATE_SHUTDOWN_DEADLINE_MS - DAEMON_EXIT_WAIT_MS).toBeGreaterThanOrEqual(5_000);
  });

  it("is derived from the one exit wait both quit and install use, never a second number", async () => {
    const daemon = await readFile(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    expect(daemon).toMatch(/import \{ DAEMON_EXIT_WAIT_MS \} from "\.\/runtimeShutdown\.js";/);
    expect(daemon).not.toMatch(/const DAEMON_EXIT_WAIT_MS\s*=/);
    expect(daemon).toMatch(/daemonExitWaitMs = DAEMON_EXIT_WAIT_MS;/);
    // The install's steps live in updateInstallSteps.ts since review 30; index.ts hands them this one deadline.
    const index = await readFile(new URL("../src/main/index.ts", import.meta.url), "utf8");
    expect(index).toMatch(/shutdownDeadlineMs: UPDATE_SHUTDOWN_DEADLINE_MS,/);
    expect(index).not.toMatch(/shutdownDeadlineMs: \d/);
    const steps = await readFile(new URL("../src/main/updateInstallSteps.ts", import.meta.url), "utf8");
    expect(steps).toMatch(/reject\(Error\("Runtime shutdown timed out"\)\), deps\.shutdownDeadlineMs\)/);
    const source = await readFile(new URL("../src/main/runtimeShutdown.ts", import.meta.url), "utf8");
    expect(source).toMatch(/UPDATE_SHUTDOWN_DEADLINE_MS = DAEMON_EXIT_WAIT_MS \+ \d/);
  });
});
