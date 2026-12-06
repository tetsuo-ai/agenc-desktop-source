import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

// Setup no longer downloads the speech model. The actual App on the browser
// mock, with a scripted local engine: where voice is offered, a missing model
// gives one step (download right there, or Settings) and never an error after
// the person spoke. The script has its own deadline and denies devices and network.
it.skipIf(process.platform === "linux")("offers the speech model where voice is offered, downloads it on request, and makes no chat until voice can listen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-whisper-model-note-test-"));
  try {
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [resolve(repoRoot, "scripts/check-whisper-model-note.cjs")], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", WHISPER_MODEL_NOTE_DIRECTORY: directory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Whisper model note harness timed out. ${stderr}`));
      }, 45_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Whisper model note harness exited ${String(code)}. ${stderr}`));
      });
    });
    expect(output).toContain("WHISPER_MODEL_NOTE_OK");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 50_000);
