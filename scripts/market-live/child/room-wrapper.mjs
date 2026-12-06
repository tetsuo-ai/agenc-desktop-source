// Diagnostic wrapper for the job room program (fixture only): runs the real program
// with the same arguments and stdio, and copies its stderr to $AGENC_FIXTURE_ROOM_LOG.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const real = new URL("./agenc-job-room.mjs", import.meta.url).pathname;
const log = process.env.AGENC_FIXTURE_ROOM_LOG ?? new URL("./room-stderr.log", import.meta.url).pathname;
appendFileSync(log, `\n=== ${new Date().toISOString()} ${process.argv.slice(2, 4).join(" ")}\n`);
const child = spawn(process.execPath, [real, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "pipe"] });
child.stderr.on("data", (d) => { process.stderr.write(d); appendFileSync(log, d); });
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => child.kill(s));
child.on("exit", (code, signal) => { appendFileSync(log, `=== exit ${code} ${signal ?? ""}\n`); process.exit(code ?? 1); });
