// Final release selection reads the app.asar from the installer selected for upload.
// Extract named members as bytes. Never execute an AppImage or an installer.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, resolve } from "node:path";
import { messagesRelease, verifyMessagesHelper } from "./stage-messages-helper.mjs";
import { checkTorFiles, checkTorNoticesAndPins } from "./stage-tor.mjs";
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

// Inspect only named files. Never unpack paths supplied by the installer.
function inspectMessages({ projectRoot, target, app, prefix, archive, type, programs }) {
  const invoke = (command, args, limit) => spawnSync(command, args, {
    stdio: ["ignore", "pipe", "pipe"], timeout: 10 * 60_000, maxBuffer: limit,
  });
  const read = (file, limit = 64 * 1024 * 1024) => {
    let result;
    if (type === "tar") result = invoke("tar", file ? ["-xOf", archive, prefix + file] : ["-tvf", archive], limit);
    else {
      const args = file ? ["x", "-so", "-mmt=1", "-t" + type, "--", archive, prefix + file] :
        ["l", "-ba", "-slt", "-t" + type, "--", archive, prefix + "agenc-tor", prefix + "agenc-tor/*",
          prefix + "agenc-messages", prefix + "agenc-messages/*", prefix + "legal/ARC-LICENSES.txt",
          prefix + "legal/THIRD-PARTY-LICENSES.txt"];
      for (const program of programs) {
        result = invoke(program, args, limit);
        if (result.error?.code !== "ENOENT") break;
      }
    }
    if (result.error || result.status !== 0) throw Error("Cannot read the Tor entries from this installer.");
    return result.stdout;
  };
  // Read permissions from the archive itself. A link or a non-executable
  // program can have the right bytes and still fail on the installed host.
  const list = read().toString().split(/\r?\n/);
  const names = [], modes = new Map();
  let path;
  for (const line of list) {
    if (type === "tar") {
      const index = line.indexOf(" " + prefix);
      if (index < 0) continue;
      path = line.slice(index + 1 + prefix.length).replace(/\/$/, "");
      names.push(path);
      modes.set(path, line.slice(0,10));
    } else if (line.startsWith("Path = ")) {
      path = line.startsWith("Path = " + prefix) ? line.slice(7 + prefix.length).replace(/\/$/, "") : undefined;
      if (path) names.push(path);
    } else if (path && /^(?:Mode|Attributes) = /.test(line)) {
      modes.set(path, line.trim().split(/\s+/).at(-1));
    }
  }
  const exact = (name, executable = false) => names.filter(value => value === name).length === 1 &&
    modes.get(name) === (executable ? "-rwxr-xr-x" : "-rw-r--r--");
  const entries = names.filter(name => /^agenc-tor(?:\/|$)/i.test(name));
  const legal = "legal/THIRD-PARTY-LICENSES.txt";
  const release = messagesRelease(projectRoot, target);
  const pin = release?.tor;
  const descriptor = "agenc-messages/relay.txt", arc = "agenc-messages/arc", notices = "legal/ARC-LICENSES.txt";
  const helper = names.filter(name => /^agenc-messages(?:\/|$)/i.test(name) || name === notices);
  if (!release && helper.length) throw Error("Unexpected Messages files in this installer.");
  let main;
  if (release) {
    if (!exact(descriptor) || !read(descriptor, 4096).equals(release.relay))
      throw Error("Tor and the Messages relay must match in the installer.");
    const hash = (file, limit) => createHash("sha256").update(read(file, limit)).digest("hex");
    if (helper.filter(name => name !== "agenc-messages").length !== 3 ||
        !exact(arc, true) || !exact(notices) || hash(arc, 200 * 1024 * 1024) !== release.pins.arc ||
        hash(notices, 16 * 1024 * 1024) !== release.notices)
      throw Error("The installed Messages helper or its notices changed.");
    main = createRequire(import.meta.url)("@electron/asar").extractFile(app, "out/main/index.js");
    if (!main.includes(release.pins.arc) || !main.includes(release.pins.descriptor))
      throw Error("The compiled Messages pins changed.");
  }
  if (!pin) {
    if (entries.length || (names.includes(legal) && read(legal).includes("Tor Expert Bundle ")))
      throw Error("Unexpected Tor files in this installer.");
    return;
  }
  if (entries.filter(name => name === "agenc-tor").length > 1 || names.filter(name => name === legal).length !== 1)
    throw Error("Check the Tor directory and license list in the installer.");
  checkTorFiles(pin, entries.filter(name => name !== "agenc-tor").map(name => name.slice("agenc-tor/".length)),
    (name, limit) => {
      const file = "agenc-tor/" + name;
      if (!exact(file, name === "tor")) throw Error("Unexpected Tor file permissions.");
      return read(file, limit);
    });
  checkTorNoticesAndPins(pin, read(legal), main);
}

export function checkInstallerSwitches(file, projectRoot = resolve(import.meta.dirname, "..")) {
  inspectInstaller(file, projectRoot);
}

// Builder supplies the target even for a custom artifact name. Local test
// builds check the same installed bytes without running release selection.
export async function checkInstallerMessages(file, projectRoot, target) {
  if (/\.dmg$/i.test(file)) {
    const { mountDmgReadOnly } = await import("./check-public-edition.mjs");
    const mounted = mountDmgReadOnly(file);
    try {
      verifyMessagesHelper({projectRoot, target, resourcesDirectory:join(mounted.mountPoint,"AgenC.app/Contents/Resources")});
    } finally { mounted.detach(); }
  } else if (/\.(deb|appimage|zip)$/i.test(file)) {
    const programs = [...fullSevenZip];
    // A closed build host has no 7-Zip of its own. The builder has fetched the full one for this file.
    if (!/\.deb$/i.test(file) && programs.every(program => spawnSync(program, ["i"], { stdio: "ignore" }).error?.code === "ENOENT")) {
      const { getPath7za } = createRequire(import.meta.url)("app-builder-lib/out/toolsets/7zip.js");
      programs.push(join(dirname(await getPath7za()), "7zz"));
    }
    inspectInstaller(file, projectRoot, target, programs);
  }
}

const fullSevenZip = ["7zz", "7z"];

function inspectInstaller(file, projectRoot, target, programs = fullSevenZip) {
  const root = mkdtempSync(join(tmpdir(), "agenc-release-payload-"));
  const app = join(root, "app.asar");
  const ext = extname(file).toLowerCase();
  try {
    // The full 7-Zip utility reads NSIS and SquashFS on both release hosts.
    const unpack = (type, archive, member, output) => {
      const args = ["x", "-so", "-mmt=1", "-t" + type, "--", archive, member];
      for (const [index, program] of programs.entries()) {
        try { return extract(program, args, output); }
        catch (error) { if (error.code !== "ENOENT" || index === programs.length - 1) throw error; }
      }
    };
    let source;
    if (ext === ".deb") {
      const members = spawnSync("ar", ["t", file], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 30_000 });
      const data = members.stdout?.split(/\r?\n/).filter(name => /^data\.tar(?:\.(?:xz|gz|zst|bz2))?$/.test(name));
      if (members.status !== 0 || data?.length !== 1) throw new Error("Missing Debian data archive.");
      const archive = join(root, data[0]);
      extract("ar", ["p", file, data[0]], archive);
      source = { target: "linux-x64", archive, type: "tar", prefix: "./opt/AgenC/resources/" };
      extract("tar", ["-xOf", archive, source.prefix + "app.asar"], app);
    } else if (ext === ".exe") {
      const archive = join(root, "app-64.7z");
      unpack("Nsis", file, "$PLUGINSDIR/app-64.7z", archive);
      source = { target: "win32-x64", archive, type: "7z", prefix: "resources/" };
    } else if (ext === ".zip") {
      source = { target: basename(file).includes("arm64") ? "darwin-arm64" : "darwin-x64",
        archive: file, type: "zip", prefix: "AgenC.app/Contents/Resources/" };
    } else {
      source = { target: ext === ".snap" ? "snap" : "linux-x64", archive: file, type: "SquashFS",
        prefix: ext === ".snap" ? "app/resources/" : "resources/" };
    }
    if (source.type !== "tar") unpack(source.type, source.archive, source.prefix + "app.asar", app);
    if (!target) assertReleaseAppSwitches(root);
    inspectMessages({ ...source, target:target ?? source.target, projectRoot, app, programs });
  } finally { rmSync(root, { recursive: true, force: true }); }
}
