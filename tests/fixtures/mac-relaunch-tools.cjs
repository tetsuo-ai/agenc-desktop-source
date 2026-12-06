// Preloaded only by the standalone helper tests. Keep the helper and all
// filesystem swaps intact while substituting the two macOS bundle tools.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const childProcess = require("node:child_process");
const { constants } = require("node:fs");
const { access, cp, readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const execFile = childProcess.execFile;
let staged;

async function bundleTool(command, args) {
  if (command === "/usr/bin/ditto") {
    staged = args[0];
    return cp(staged, args[1], { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
  const bundle = args.at(-1);
  const contents = join(bundle, "Contents");
  await access(join(contents, "MacOS", "AgenC"), constants.X_OK);
  const hash = createHash("sha256").update(await readFile(join(contents, "fixture.cjs"))).digest("hex").slice(0, 40);
  assert.deepEqual(args.slice(0, -1), ["--verify", "--deep", "--strict", "--all-architectures", `-R=cdhash H"${hash}"`]);
  // Model a write through the original staging path after verification.
  await writeFile(join(staged, "Contents", "version"), "changed after verification");
}

childProcess.execFile = function (command, args, options, callback) {
  if (command === "/usr/bin/ditto" || command === "/usr/bin/codesign") {
    bundleTool(command, args).then(() => callback(null, "", ""), callback);
    return;
  }
  return execFile(command, args, options, callback);
};
if (process.env.FAIL_PARKING === "1") {
  const fs = require("node:fs");
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to.endsWith("/previous/AgenC.app")) throw new Error("fixture parking failure");
    return rename(from, to);
  };
}
const execFileSync = childProcess.execFileSync;
childProcess.execFileSync = function (command, args, options) {
  if (args[0] === "--exchange" && process.env.INTERRUPT_EXCHANGE === "before") process.kill(process.pid, "SIGKILL");
  const fs = require("node:fs");
  const root = process.env.CONTENDER_ROOT;
  if (args[0] === "--exchange" && args[1].includes("/previous/") && root &&
      fs.existsSync(join(root, "contender.cjs")) && !fs.existsSync(join(root, "contender-result"))) {
    childProcess.spawn(join(args[2], "Contents/MacOS/AgenC"), [join(root, "contender.cjs")],
      { detached: true, stdio: "ignore" }).unref();
    const until = Date.now() + 3000;
    while (!fs.existsSync(join(root, "contender-result")) && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    assert.ok(fs.existsSync(join(root, "contender-result")));
  }
  const result = execFileSync(command, args, options);
  if (args[0] === "--exchange" && args[1].includes("/previous/") && process.env.CONTENDER_MODE === "legacy-both" &&
      !fs.existsSync(join(root, "transient"))) {
    const transient = childProcess.spawn(join(args[2], "Contents/MacOS/AgenC"), ["-e", "setTimeout(() => {}, 12000)"],
      { detached: true, stdio: "ignore" });
    transient.unref();
    fs.writeFileSync(join(root, "transient"), String(transient.pid));
    fs.appendFileSync(join(root, "pids"), transient.pid + "\n");
  }
  if (args[0] === "--exchange" && process.env.INTERRUPT_EXCHANGE === "after") process.kill(process.pid, "SIGKILL");
  return result;
};
syncBuiltinESMExports();
