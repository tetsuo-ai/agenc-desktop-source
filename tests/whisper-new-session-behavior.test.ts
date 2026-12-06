import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

// Full renderer integration with private Chromium storage and synthetic audio.
// The script has its own deadline, cleanup, and native-permission/network denial.
it.skipIf(process.platform === "linux")("keeps sequential Whisper turns unqueued, recovers busy overflow and cancels stale creation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-whisper-new-session-test-"));
  try {
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [resolve(repoRoot, "scripts/check-whisper-new-session.cjs")], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", WHISPER_NEW_SESSION_DIRECTORY: directory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Whisper new-session harness timed out. ${stderr}`));
      }, 45_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Whisper new-session harness exited ${String(code)}. ${stderr}`));
      });
    });
    const marker = "WHISPER_NEW_SESSION_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Whisper new-session harness returned no result. ${output}`);
    expect(JSON.parse(line.slice(marker.length))).toEqual({
      idleBeforeSpeech: true,
      draftPreserved: true,
      promptSessions: Array(7).fill("voice-session-1"),
      completedSpokenTurns: 7,
      sequentialQueueLengths: [0, 0, 0, 0, 0, 0, 0],
      busyRecovery: {
        maximumQueued: 5,
        drainLengths: [4, 3, 2, 1, 0],
        retainedText: "Spoken message 7",
        crossSessionRetryDisabled: true,
        explicitRetryCount: 1,
        completed: 7,
        queueAfter: 0,
        microphones: 1,
        stoppedMicrophones: 1,
        copies: ["Spoken message 7"],
      },
      creates: 1,
      fakeMicrophones: 1,
      rejectedMicrophones: 0,
      cancelledMicrophones: 0,
      stoppedMicrophones: 0,
      navigatedMicrophones: 0,
      newSessionMicrophones: 0,
      delayedSnapshotDraft: "Latest draft edited while the session row was pending",
      snapshotGapCancellations: [
        { reason: "stop", microphones: 0 },
        { reason: "navigate", microphones: 0 },
        { reason: "new-session", microphones: 0 },
        { reason: "config", microphones: 0 },
        { reason: "connection-generation", microphones: 0 },
      ],
      permissionRequests: 0,
      externalRequests: [],
    });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 50_000);
