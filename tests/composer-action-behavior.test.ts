import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

// Actual rendering, typing timer and shared capture pipeline, with no real device.
// Linux CI has no compositor; the standalone harness remains runnable under Xvfb.
it.skipIf(process.platform === "linux")("renders composer actions and pulses Whisper only for real VAD speech", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-composer-action-test-"));
  try {
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [resolve(repoRoot, "scripts/check-composer-action.cjs")], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", COMPOSER_ACTION_DIRECTORY: directory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Composer action harness timed out. ${stderr}`));
      }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Composer action harness exited ${String(code)}. ${stderr}`));
      });
    });
    const marker = "COMPOSER_ACTION_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Composer action harness returned no result. ${output}`);
    expect(JSON.parse(line.slice(marker.length))).toEqual({
      emptyVoice: true, textAndAttachmentSend: true, typingIdle: true, responseStop: true,
      sharedWhisper: true, vadPulseAndSilence: true, pausedResume: true, waveformSetting: true,
      cancelledTranscript: true, preservedDraft: true, reducedMotion: true,
      themes: ["dark", "light", "glass-dark", "glass-light"],
      targetSize: 44, circleSize: 26,
      capsuleSize: { width: 64, height: 24 }, capsuleTarget: { width: 82, height: 44 },
      auroraDefault: true, smoothTransitions: true, ambientSilence: true, stopContrast: true,
      disposed: true, permissionRequests: 0, externalRequests: [],
    });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 45_000);
