import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

type Scenario = "reload" | "stop" | "storage" | "hydration" | "dead" | "recovery" | "vanish" | "legacy" | "delete";

/**
 * Full renderer with a test-only main process and Core that outlive a reload
 * of the window. Desktop reserving a turn and Core taking the message are
 * separate steps there, as they are in the app.
 */
async function runScenario(scenario: Scenario): Promise<unknown> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-queued-prompts-test-"));
  try {
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--no-sandbox", resolve(repoRoot, "scripts/check-queued-prompts.cjs"), `--scenario=${scenario}`], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", QUEUED_PROMPTS_DIRECTORY: directory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Queued prompts harness timed out. ${stderr}`));
      }, 55_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Queued prompts harness exited ${String(code)}. ${stderr}`));
      });
    });
    const marker = "QUEUED_PROMPTS_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Queued prompts harness returned no result. ${output}`);
    return JSON.parse(line.slice(marker.length));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

it("keeps queued prompts across a renderer reload and sends each exactly once", async () => {
  expect(await runScenario("reload")).toEqual({
    afterReload: ["Second message", "Third message", "Fourth message"],
    drained: ["First message", "Second message", "Fourth message"],
    // Core took it before the reload, so it neither comes back nor goes out again.
    lostAnswer: { queued: [], sixthSends: 1 },
    // It never reached Core, so it comes back and goes out once.
    unanswered: { calls: 2, admitted: 1 },
    // Desktop accepted it, the window reloaded, and the send failed before
    // Core took it: it comes back held, and goes out once when resumed.
    unsent: { queued: ["Tenth message"], paused: "Paused. The first message was not sent.", tenthSends: 1 },
    // Each drained prompt was saved as sent, under its id, before it left.
    savedBeforeSend: [
      "Second message", "Fourth message", "Sixth message", "Eighth message", "Eighth message",
      "Tenth message", "Tenth message", "Twelfth message",
    ],
    admitted: [
      "First message", "Second message", "Fourth message", "Fifth message", "Sixth message",
      "Seventh message", "Eighth message", "Ninth message", "Tenth message", "Eleventh message",
      "Twelfth message",
    ],
  });
}, 60_000);

it("holds queued prompts after Stop until the user sends again", async () => {
  expect(await runScenario("stop")).toEqual({
    stopped: {
      calls: ["First message"],
      queued: ["Second message", "Third message"],
      paused: "Paused after stop.",
    },
    resumed: ["First message", "Second message", "Third message"],
    steered: ["Fourth message", "Sixth message", "Fifth message"],
    submittedAgain: ["Seventh message", "Eighth message", "Ninth message"],
    // A failed turn keeps today's behavior: the queue goes on.
    afterFailure: ["Tenth message", "Eleventh message"],
    rowSend: ["Twelfth message", "Fourteenth message", "Thirteenth message"],
    // Stopped before Core took it: back in the queue, held.
    stoppedOnItsWay: { queued: ["Sixteenth message"], paused: "Paused after stop." },
    // Steered before Core took the drained prompt: the steered one goes
    // first, and the stopped one follows under its own id.
    earlySteer: ["Seventeenth message", "Eighteenth message", "Nineteenth message", "Eighteenth message"],
    admitted: true,
  });
}, 60_000);

it("never sends a prompt twice when storage cannot save its hand-off", async () => {
  expect(await runScenario("storage")).toEqual({
    // Once a write fails the session lives in memory only, and says so.
    storage: {
      inFlight: "These messages will not survive a reload.",
      unsaved: "These messages will not survive a reload.",
      afterReload: [],
      calls: ["First message", "Second message"],
    },
  });
}, 60_000);

it("brings back a prompt it cannot check after a reload as a held row", async () => {
  expect(await runScenario("hydration")).toEqual({
    hydration: {
      queued: ["Second message"],
      paused: "Paused. The first message may not have been sent.",
      admitted: ["First message", "Second message"],
    },
  });
}, 60_000);

it("leaves a prompt to the dead-agent recovery without keeping a copy", async () => {
  expect(await runScenario("dead")).toEqual({
    dead: { oldSessionStored: false, admitted: ["First message", "Second message"] },
  });
}, 60_000);

it("keeps a prompt the dead-agent recovery is carrying across a reload", async () => {
  expect(await runScenario("recovery")).toEqual({
    // The first replacement never answered; the one after the reload took it.
    recovery: { admitted: ["First message", "Second message"], creates: 2 },
  });
}, 60_000);

it("carries a vanished session's prompt, image and all, across a reload", async () => {
  expect(await runScenario("vanish")).toEqual({
    // Sent once to the session that vanished, where Core never took it, and
    // once to the replacement the recovery resumed after the reload.
    vanish: { sends: 2, admitted: 2, images: ["/home/demo/projects/agenc-desktop/diagram.png"] },
  });
}, 60_000);

it("never resends to a daemon whose transcript cannot confirm a message", async () => {
  expect(await runScenario("legacy")).toEqual({
    legacy: {
      calls: ["First message", "Second message"],
      queued: ["Second message"],
      paused: "Paused. The first message may not have been sent.",
    },
  });
}, 60_000);

it("drops the queue of a session the user deletes", async () => {
  expect(await runScenario("delete")).toEqual({
    deleted: { calls: ["First message"], stored: [] },
  });
}, 60_000);
