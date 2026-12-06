const { execFileSync } = require("node:child_process");
const { mkdirSync } = require("node:fs");
const { dirname, join } = require("node:path");

function buildWalletProcess(root, output, platform, arch) {
  if (platform === "win32") return;
  if (platform !== process.platform || (platform === "linux" && arch !== process.arch)) {
    throw new Error("Build the wallet process helper on its target platform.");
  }
  mkdirSync(dirname(output), { recursive: true });
  const target = platform === "darwin" ? ["-arch", arch === "x64" ? "x86_64" : arch, "-mmacosx-version-min=13.0", "-lproc"] : [];
  execFileSync("cc", [...target, "-std=c11", "-O2", "-Wall", "-Wextra", "-o", output, join(root, "native/wallet-process.c")]);
}
module.exports = buildWalletProcess;
if (require.main === module) buildWalletProcess(process.cwd(), join(process.cwd(), "node_modules/.cache/agenc-desktop/wallet-process"), process.platform, process.arch);
