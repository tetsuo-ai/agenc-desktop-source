import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

// Run native UI fixtures serially. This fixture has no production preload or
// daemon; selecting a decorative style cannot record, transcribe, or send text.
it.skipIf(process.platform === "linux")("selects and persists five Whisper waves without opening audio or changing chat state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-whisper-wave-selector-test-"));
  try {
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [resolve(repoRoot, "scripts/check-whisper-wave-selector.cjs")], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", WHISPER_WAVE_SELECTOR_DIRECTORY: directory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        // Wait for close before the finally block removes Chromium's profile.
      }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Whisper wave selector harness exited ${String(code)} (${String(signal)}). ${stderr}`));
      });
    });
    const marker = "WHISPER_WAVE_SELECTOR_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Whisper wave selector returned no result. ${output}`);
    expect(JSON.parse(line.slice(marker.length))).toEqual({
      styles: ["aurora", "tide", "ember", "prism", "signal"],
      legacyDefault: "aurora", restoredStyle: "signal", keyboard: true,
      previewPanel: true, centeredControl: true, reducedMotion: true,
      layouts: [360, 1280].flatMap(width => ["light", "dark", "glass-light", "glass-dark"].map(theme => ({ width, theme }))),
      nativeStatusOnly: true, microphoneRequests: 0, mutations: [], permissionRequests: 0, externalRequests: [],
    });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 45_000);
