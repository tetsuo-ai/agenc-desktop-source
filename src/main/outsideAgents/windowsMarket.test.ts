import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { listenWindowsPipe } from "../../vendor/agenc-wallet/windows-pipe.js";

it.runIf(process.platform === "win32")(
  "confines a real harness to its project and scoped pipe",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "market-scope-"));
    const project = join(root, "project");
    const runtime = join(root, "runtime");
    const other = join(root, "other");
    const profile = "AgenC.OA" + randomBytes(12).toString("hex");
    const name = "agenc-market-test-" + randomBytes(8).toString("hex");
    // The owner's pipe is Node's own; the scoped one is market-pipe.exe's.
    const ownerPipe = "\\\\.\\pipe\\" + name + "-owner";
    const scopedPipe = "\\\\.\\pipe\\LOCAL\\" + name + "-scoped";
    const stops: Array<() => void> = [];
    try {
      for (const directory of [project, runtime, other]) await mkdir(directory);
      const ownerFile = join(root, "owner-marker");
      const otherFile = join(other, "marker");
      await writeFile(ownerFile, "owner");
      await writeFile(otherFile, "other");
      const node = join(runtime, "node.exe");
      await copyFile(process.execPath, node);
      const script = join(runtime, "scope.cjs");
      await writeFile(
        script,
        `
      const fs = require("node:fs");
      const net = require("node:net");
      const [project, ownerFile, otherFile, ownerPipe, scopedPipe] = process.argv.slice(2);
      const readable = path => {try {fs.readFileSync(path);return true;} catch {return false;}};
      const echo = socketPath => new Promise(resolve => {
        const client = net.connect(socketPath);
        client.setTimeout(5000, () => client.destroy());
        client.on("error", () => resolve(false));
        client.on("close", () => resolve(false));
        client.on("connect", () => client.write("scope"));
        client.on("data", b => { resolve(b.toString() === "scope");client.destroy(); });
      });
      (async () => {
        fs.writeFileSync(require("node:path").join(project,"own"),"own");
        console.log(JSON.stringify([readable(ownerFile),readable(otherFile),await echo(ownerPipe),await echo(scopedPipe)]));
      })().catch(() => process.exit(1));
    `,
      );
      const pipeHelper =
        process.env.AGENC_TEST_MARKET_PIPE_HELPER ??
        resolve("packaging/windows-market/market-pipe.exe");
      for (const [pipe, scope] of [
        [ownerPipe, ""],
        [scopedPipe, profile],
      ] as const) {
        stops.push(
          await listenWindowsPipe(
            pipe,
            (client) => client.on("data", (data) => client.write(data)),
            scope,
            { helper: pipeHelper },
          ),
        );
      }
      const helper =
        process.env.AGENC_TEST_MARKET_LAUNCHER ??
        resolve("packaging/windows-market/market-appcontainer.exe");
      const { stdout } = await promisify(execFile)(
        helper,
        [
          profile,
          project,
          runtime,
          node,
          script,
          project,
          ownerFile,
          otherFile,
          ownerPipe,
          scopedPipe,
        ],
        { timeout: 30_000 },
      );
      expect(JSON.parse(stdout.trim())).toEqual([false, false, false, true]);
    } finally {
      for (const stop of stops) stop();
      await rm(root, { recursive: true, force: true });
    }
  },
  100_000,
);
