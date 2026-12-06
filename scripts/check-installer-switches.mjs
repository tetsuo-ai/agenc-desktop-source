// Final release selection reads the app.asar from the installer selected for upload.
// Extract named members as bytes. Never execute an AppImage or an installer.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { assertReleaseAppSwitches } from "./plan-paid-jobs.mjs";

function extract(command, args, output) {
  const fd = openSync(output, "w", 0o600);
  try {
    const result = spawnSync(command, args, {
      stdio: ["ignore", fd, "pipe"], encoding: "utf8", timeout: 10 * 60_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0 || !statSync(output).size) throw new Error(`Could not extract the release payload with ${command}.`);
  } finally { closeSync(fd); }
}

export function checkInstallerSwitches(file) {
  const root = mkdtempSync(join(tmpdir(), "agenc-release-payload-"));
  const app = join(root, "app.asar");
  const ext = extname(file).toLowerCase();
  try {
    // The full 7-Zip utility reads NSIS and SquashFS on both release hosts.
    const unpack = (type, archive, member, output) => {
      const args = ["x", "-so", "-mmt=1", "-t" + type, "--", archive, member];
      try { extract("7zz", args, output); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        extract("7z", args, output);
      }
    };
    if (ext === ".deb") {
      const members = spawnSync("ar", ["t", file], { encoding: "utf8", timeout: 30_000 });
      const data = members.stdout?.split(/\r?\n/).filter(name => /^data\.tar(?:\.(?:xz|gz|zst|bz2))?$/.test(name));
      if (members.status !== 0 || data?.length !== 1) throw new Error("Missing Debian data archive.");
      const archive = join(root, data[0]);
      extract("ar", ["p", file, data[0]], archive);
      extract("tar", ["-xOf", archive, "./opt/AgenC/resources/app.asar"], app);
    } else if (ext === ".exe") {
      const archive = join(root, "app-64.7z");
      unpack("Nsis", file, "$PLUGINSDIR/app-64.7z", archive);
      unpack("7z", archive, "resources/app.asar", app);
    } else if (ext === ".zip") {
      unpack("zip", file, "AgenC.app/Contents/Resources/app.asar", app);
    } else {
      unpack("SquashFS", file, ext === ".snap" ? "app/resources/app.asar" : "resources/app.asar", app);
    }
    assertReleaseAppSwitches(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
