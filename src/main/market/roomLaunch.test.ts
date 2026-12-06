import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { monotonicMs } from "./jobRoom/bootClock.js";
import { walletRoomLaunch } from "./roomLaunch.js";

it.skipIf(!["linux", "darwin"].includes(process.platform))("authenticates the peer process and reads the wallet's exact job arguments", async () => {
  const rooms = await mkdtemp(join(tmpdir(), "peer-"));
  const program = join(rooms, "test room.mjs");
  const path = join(rooms, "sock");
  const task = "1".repeat(32);
  const deadline = monotonicMs() + 60_000;
  let wallet = process.pid;
  let registered = program;
  const server = createServer(socket => {
    socket.resume();
    void walletRoomLaunch(socket, wallet, process.execPath, registered, rooms)
      .then(result => socket.end(JSON.stringify(result)));
  });
  const run = async (...argv: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [program, ...argv], { env: { TEST_SOCKET: path }, timeout: 5000 });
    return JSON.parse(stdout);
  };
  try {
    await writeFile(program, 'import { connect } from "node:net"; connect(process.env.TEST_SOCKET).pipe(process.stdout);');
    await new Promise<void>((done, fail) => server.once("error", fail).listen(path, done));
    const args = ["job", join(rooms, "agent_1"), "/core", "60", "/assets", "", "", "28",
      "boot:" + deadline, "external", JSON.stringify({ task, executor: "codex-api" }), "own and two words"];
    expect(await run(...args)).toEqual({ agent: "agent_1", pid: expect.any(Number), own: false, task, executor: "codex-api", deadline });
    expect(await run("self-test", "/assets", rooms)).toEqual({ check: true });
    expect(await run("self-test", "/assets", join(rooms, "other"))).toBeNull();
    args[8] = "boot:1";
    expect(await run(...args)).toBeNull();
    registered = join(rooms, "another.mjs");
    expect(await run("self-test", "/assets", rooms)).toBeNull();
    registered = program;
    wallet = process.ppid;
    expect(await run("self-test", "/assets", rooms)).toBeNull();
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(rooms, { recursive: true, force: true });
  }
});
