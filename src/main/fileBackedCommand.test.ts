import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runFileBackedCommand } from "./fileBackedCommand.js";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("runFileBackedCommand", () => {
  it("preserves large JSON when the child exits immediately after writing", async () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-file-command-test-"));
    roots.push(root);
    const script = join(root, "write-json.cjs");
    const payload = "skill metadata ".repeat(32_768);
    writeFileSync(
      script,
      `process.stdout.write(JSON.stringify({ payload: ${JSON.stringify(payload)} }));\n` +
        "process.exit(0);\n",
    );

    const result = await runFileBackedCommand({
      command: process.execPath,
      args: [script],
      cwd: root,
      env: process.env,
      timeoutMs: 5_000,
      maxOutputBytes: 1024 * 1024,
    });

    expect(result).toMatchObject({
      code: 0,
      stderr: "",
      timedOut: false,
      outputExceeded: false,
    });
    expect(JSON.parse(result.stdout)).toEqual({ payload });
  });

  it("fails closed when captured output exceeds its bound", async () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-file-command-limit-test-"));
    roots.push(root);
    const script = join(root, "write-too-much.cjs");
    writeFileSync(script, "process.stdout.write('x'.repeat(256 * 1024));\n");

    const result = await runFileBackedCommand({
      command: process.execPath,
      args: [script],
      cwd: root,
      env: process.env,
      timeoutMs: 5_000,
      maxOutputBytes: 32 * 1024,
    });

    expect(result.outputExceeded).toBe(true);
    expect(result.stdout).toBe("");
  });

  it("stops a still-running command after it crosses the output bound", async () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-file-command-live-limit-test-"));
    roots.push(root);
    const script = join(root, "write-forever.cjs");
    writeFileSync(
      script,
      [
        "const chunk = Buffer.alloc(64 * 1024, 120);",
        "setInterval(() => process.stdout.write(chunk), 1);",
      ].join("\n"),
    );

    const startedAt = Date.now();
    const result = await runFileBackedCommand({
      command: process.execPath,
      args: [script],
      cwd: root,
      env: process.env,
      timeoutMs: 5_000,
      maxOutputBytes: 32 * 1024,
    });

    expect(result.outputExceeded).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(2_500);
  });
});
