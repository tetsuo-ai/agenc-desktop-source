#!/usr/bin/env node

/**
 * Hermetic macOS distribution smoke test.
 *
 * This intentionally gives the packaged app an empty HOME and a PATH without
 * npm/Homebrew locations. If Core is accidentally resolved from a developer's
 * machine, the probe fails before the app can report `ready`.
 */

import { verifyMessagesHelper } from "./stage-messages-helper.mjs";
import { assertReleaseAppSwitches, checkPackedPlanSwitch, packedAppTestCdp } from "./plan-paid-jobs.mjs";
import { checkPackedFuses } from "./electron-fuses.mjs";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseSmokeArguments, runPackagedSmoke } from "./check-whisper-packaged.mjs";
import { checkBytes, checkSignature, validateVfkitPin } from "./fetch-vfkit.mjs";

const STARTING_LINE = /\[runtime-readiness\]\s+starting\b/;
const HYDRATING_LINE = /\[runtime-readiness\]\s+hydrating\b/;
const READY_LINE = /\[runtime-readiness\]\s+ready\s+health=1\s+providers=1\s+sessions=1\s+plugins=1\s+skills=1\b/;
const DEFAULT_TIMEOUT_MS = 120_000;
const PLUGIN_FIXTURE_NAME = "packaged-smoke-plugin";
const PLUGIN_FIXTURE_MARKETPLACE = "distribution-smoke";

function fail(message) {
  throw new Error(message);
}

function parseArguments(argv) {
  const result = { appPath: "", launch: true, keepHome: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--app") {
      result.appPath = argv[index + 1] ?? "";
      index += 1;
    } else if (argument === "--no-launch") {
      result.launch = false;
    } else if (argument === "--keep-home") {
      result.keepHome = true;
    } else {
      fail(`Unknown argument: ${argument}`);
    }
  }
  return result;
}

function findDefaultApp() {
  const dist = resolve("dist");
  if (!existsSync(dist)) return "";
  const candidates = [];
  for (const directory of readdirSync(dist, { withFileTypes: true })) {
    if (!directory.isDirectory() || !directory.name.startsWith("mac")) continue;
    const directoryPath = join(dist, directory.name);
    for (const entry of readdirSync(directoryPath, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(".app")) {
        candidates.push(join(directoryPath, entry.name));
      }
    }
  }
  const hostArchToken = process.arch === "arm64" ? "arm" : "x64";
  return (
    candidates.find((candidate) => candidate.toLowerCase().includes(hostArchToken)) ??
    candidates[0] ??
    ""
  );
}

function requireContainedFile(root, relativePath, label) {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/).some((part) => part === "" || part === "." || part === "..")
  ) {
    fail(`${label} is not a canonical relative path`);
  }
  const destination = resolve(root, relativePath);
  const within = relative(resolve(root), destination);
  if (within === "" || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    fail(`${label} escapes the private Core root`);
  }
  if (!existsSync(destination) || !statSync(destination).isFile()) {
    fail(`${label} does not exist: ${destination}`);
  }
  return destination;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: DEFAULT_TIMEOUT_MS,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    fail(
      `${basename(command)} ${args.join(" ")} failed (${result.status})\n` +
        `${result.stdout ?? ""}${result.stderr ?? ""}`,
    );
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function parseJsonCommand(
  nodeCommand,
  agencCommand,
  args,
  environment,
  cwd = environment.HOME,
) {
  const { stdout } = run(nodeCommand, [agencCommand, ...args], {
    env: environment,
    cwd,
  });
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`AgenC ${args.join(" ")} did not emit JSON`, { cause: error });
  }
}

function cleanEnvironment(home, nodeCommand) {
  return {
    HOME: home,
    AGENC_HOME: join(home, ".agenc"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    PATH: `${dirname(nodeCommand)}:/usr/bin:/bin`,
    TMPDIR: tmpdir(),
    LANG: "C",
    LC_ALL: "C",
    USER: "agenc-smoke",
    LOGNAME: "agenc-smoke",
    SHELL: "/bin/zsh",
    AGENC_FORCE_ONBOARDING: "1",
    AGENC_DESKTOP_DISTRIBUTION_SMOKE: "1",
  };
}

async function waitForPackagedReady(executable, environment, timeoutMs) {
  const child = spawn(executable, [
    `--user-data-dir=${join(environment.HOME, ".agenc-desktop-user-data")}`,
  ], {
    env: environment,
    cwd: environment.HOME,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const append = (chunk) => {
    if (process.env.AGENC_DISTRIBUTION_SMOKE_VERBOSE === "1") {
      process.stdout.write(chunk);
    }
    output += chunk.toString("utf8");
    if (output.length > 2_000_000) output = output.slice(-1_000_000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);

  try {
    await new Promise((accept, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Packaged app did not report runtime ready within ${timeoutMs}ms\n${output}`));
      }, timeoutMs);
      const inspect = () => {
        if (!READY_LINE.test(output)) return;
        clearTimeout(timeout);
        accept();
      };
      child.stdout.on("data", inspect);
      child.stderr.on("data", inspect);
      child.once("exit", (code, signal) => {
        if (READY_LINE.test(output)) return;
        clearTimeout(timeout);
        reject(new Error(`Packaged app exited before ready (${code ?? signal})\n${output}`));
      });
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await new Promise((accept) => {
      const force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        accept();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(force);
        accept();
      });
    });
  }
  const starting = output.search(STARTING_LINE);
  const hydrating = output.search(HYDRATING_LINE);
  const ready = output.search(READY_LINE);
  if (starting < 0 || hydrating <= starting || ready <= hydrating) {
    throw new Error(`Packaged app readiness phases were missing or out of order\n${output}`);
  }
  return output;
}

function requireObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} is not an object`);
  }
  return value;
}

function requireArray(value, label, { nonEmpty = false } = {}) {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    fail(`${label} is not ${nonEmpty ? "a non-empty" : "an"} array`);
  }
  return value;
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function createPluginInstallFixture(root) {
  const repository = join(root, "fixture-repository");
  const plugin = join(repository, "plugins", PLUGIN_FIXTURE_NAME);
  const marketplace = join(root, "fixture-marketplace");
  mkdirSync(join(plugin, ".agenc-plugin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(plugin, "commands"), { recursive: true, mode: 0o700 });
  writeJson(join(plugin, ".agenc-plugin", "plugin.json"), {
    name: PLUGIN_FIXTURE_NAME,
    version: "1.0.0",
    description: "Packaged plugin-install smoke fixture",
    commands: "./commands",
  });
  writeFileSync(
    join(plugin, "commands", "hello.md"),
    "# Hello from the packaged plugin fixture\n",
    { mode: 0o600 },
  );

  const gitEnvironment = {
    HOME: root,
    PATH: "/usr/bin:/bin",
    TMPDIR: tmpdir(),
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "AgenC distribution smoke",
    GIT_AUTHOR_EMAIL: "distribution-smoke@invalid.example",
    GIT_COMMITTER_NAME: "AgenC distribution smoke",
    GIT_COMMITTER_EMAIL: "distribution-smoke@invalid.example",
  };
  const gitOptions = { cwd: root, env: gitEnvironment };
  run("/usr/bin/git", ["init", "--quiet", repository], gitOptions);
  run("/usr/bin/git", ["-C", repository, "add", "."], gitOptions);
  run(
    "/usr/bin/git",
    ["-C", repository, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture"],
    gitOptions,
  );
  const revision = run(
    "/usr/bin/git",
    ["-C", repository, "rev-parse", "HEAD"],
    gitOptions,
  ).stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(revision)) fail("fixture Git revision is invalid");

  mkdirSync(join(marketplace, ".agenc-plugin"), {
    recursive: true,
    mode: 0o700,
  });
  writeJson(join(marketplace, ".agenc-plugin", "marketplace.json"), {
    metadata: {
      name: PLUGIN_FIXTURE_MARKETPLACE,
      displayName: "Distribution Smoke",
    },
    plugins: [{
      name: PLUGIN_FIXTURE_NAME,
      source: {
        source: "git-subdir",
        url: pathToFileURL(repository).href,
        path: `plugins/${PLUGIN_FIXTURE_NAME}`,
        sha: revision,
      },
      category: "developer-tools",
      policy: {
        installation: "AVAILABLE",
        authentication: "ON_USE",
      },
    }],
  });
  return { marketplace };
}

function assertPathInside(root, path, label) {
  const canonicalRoot = realpathSync(root);
  const canonicalPath = realpathSync(path);
  const within = relative(canonicalRoot, canonicalPath);
  if (
    within === "" ||
    within === ".." ||
    within.startsWith(`..${sep}`) ||
    isAbsolute(within)
  ) {
    fail(`${label} is outside its expected root`);
  }
  return canonicalPath;
}

function verifyPackagedPluginInstall(nodeCommand, agencCommand, home) {
  const fixture = createPluginInstallFixture(home);
  const platformHome = join(home, "home");
  const workspace = join(home, "workspace");
  mkdirSync(platformHome, { recursive: true, mode: 0o700 });
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const environment = {
    ...cleanEnvironment(platformHome, nodeCommand),
    // This probe is deliberately offline. It exercises the full Git-backed
    // install path without registering or fetching the official marketplace.
    AGENC_SKIP_OFFICIAL_MARKETPLACE: "1",
  };
  const commandOptions = { env: environment, cwd: workspace };
  run(nodeCommand, [
    agencCommand,
    "plugin",
    "marketplace",
    "add",
    fixture.marketplace,
    "--name",
    PLUGIN_FIXTURE_MARKETPLACE,
  ], commandOptions);

  const catalog = requireObject(parseJsonCommand(
    nodeCommand,
    agencCommand,
    ["plugin", "marketplace", "catalog", "--product", "desktop", "--json"],
    environment,
    workspace,
  ), "fixture marketplace catalog");
  const catalogErrors = requireArray(catalog.errors, "fixture marketplace errors");
  if (catalogErrors.length !== 0) fail("fixture marketplace catalog contains errors");
  const marketplaces = requireArray(
    catalog.marketplaces,
    "fixture marketplaces",
    { nonEmpty: true },
  );
  if (marketplaces.length !== 1) {
    fail("offline fixture probe registered an unexpected marketplace");
  }
  const marketplace = requireObject(marketplaces[0], "fixture marketplace");
  if (
    marketplace.name !== PLUGIN_FIXTURE_MARKETPLACE ||
    marketplace.sourceType !== "local"
  ) {
    fail("fixture marketplace identity is incorrect");
  }
  const catalogPlugins = requireArray(
    marketplace.plugins,
    "fixture marketplace plugins",
    { nonEmpty: true },
  );
  if (
    catalogPlugins.length !== 1 ||
    catalogPlugins[0]?.id !== `${PLUGIN_FIXTURE_NAME}@${PLUGIN_FIXTURE_MARKETPLACE}`
  ) {
    fail("fixture plugin is missing from its marketplace catalog");
  }

  const install = requireObject(parseJsonCommand(
    nodeCommand,
    agencCommand,
    [
      "plugin",
      "marketplace",
      "install",
      `${PLUGIN_FIXTURE_NAME}@${PLUGIN_FIXTURE_MARKETPLACE}`,
      "--product",
      "desktop",
      "--json",
    ],
    environment,
    workspace,
  ), "fixture plugin install result");
  if (
    install.kind !== "agenc.plugin.marketplace.install" ||
    install.ok !== true ||
    install.pluginId !== `${PLUGIN_FIXTURE_NAME}@${PLUGIN_FIXTURE_MARKETPLACE}` ||
    install.resolutionKind !== "git" ||
    install.signatureVerified !== false
  ) {
    fail("fixture plugin install result is invalid");
  }
  if (typeof install.destination !== "string") {
    fail("fixture plugin install destination is missing");
  }
  const pluginStorageRoot = join(environment.AGENC_HOME, "plugins");
  const destination = assertPathInside(
    pluginStorageRoot,
    install.destination,
    "fixture plugin install destination",
  );
  requireContainedFile(destination, ".agenc-plugin/plugin.json", "installed fixture manifest");
  const installedCommand = requireContainedFile(
    destination,
    "commands/hello.md",
    "installed fixture command",
  );
  if (readFileSync(installedCommand, "utf8") !== "# Hello from the packaged plugin fixture\n") {
    fail("installed fixture command contents changed");
  }

  const installed = requireObject(
    parseJsonCommand(
      nodeCommand,
      agencCommand,
      ["plugin", "list", "--json"],
      environment,
      workspace,
    ),
    "post-install plugin inventory",
  );
  const installedErrors = requireArray(installed.errors, "post-install plugin errors");
  if (installedErrors.length !== 0) fail("post-install plugin inventory contains errors");
  const installedPlugins = requireArray(
    installed.plugins,
    "post-install plugins",
    { nonEmpty: true },
  );
  if (!installedPlugins.some((entry) => entry?.id === PLUGIN_FIXTURE_NAME)) {
    fail("installed fixture is missing from the plugin inventory");
  }
}

const arguments_ = parseArguments(process.argv.slice(2));
const appPath = resolve(arguments_.appPath || findDefaultApp());
if (!appPath.endsWith(".app") || !existsSync(appPath)) {
  fail(`A packaged .app was not found${arguments_.appPath ? ` at ${appPath}` : " under dist/"}`);
}

const resources = join(appPath, "Contents", "Resources");
verifyMessagesHelper({ resourcesDirectory: resources, target: `darwin-${process.arch}`, smoke: true });
if (process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1") checkPackedPlanSwitch(resources);
else assertReleaseAppSwitches(resources);
const coreRoot = join(resources, "agenc-core");
const manifestPath = join(coreRoot, "runtime-manifest.json");
if (!existsSync(manifestPath)) fail(`Private Core manifest is missing: ${manifestPath}`);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (manifest.schemaVersion !== 1 || manifest.platform !== "darwin") {
  fail("Private Core manifest is not the expected macOS schema");
}
if (manifest.arch !== process.arch) {
  fail(`This host is ${process.arch}, but the selected app bundles ${manifest.arch}`);
}
const agencCommand = requireContainedFile(coreRoot, manifest.bins?.agenc, "AgenC CLI");
const nodeCommand = requireContainedFile(coreRoot, manifest.bins?.node, "Private Node runtime");
const execaEntry = requireContainedFile(coreRoot, "node_modules/execa/index.js", "execa entry point");

console.log(`app: ${appPath}`);
console.log(`private Core: ${manifest.runtimeVersion} (${manifest.platform}-${manifest.arch})`);

run("plutil", ["-lint", join(appPath, "Contents", "Info.plist")]);
run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]);
run("codesign", ["--verify", "--strict", "--verbose=2", nodeCommand]);
// The job room's program, and vfkit beside it as Red Hat ships it: the pinned
// bytes, their signature and the virtualization entitlement (stage-job-room.mjs).
const jobRoomDir = join(appPath, "Contents", "Resources", "agenc-wallet");
requireContainedFile(jobRoomDir, "job-room.mjs", "job room program");
const vfkitPath = requireContainedFile(jobRoomDir, "vfkit", "job room vfkit");
requireContainedFile(jobRoomDir, "vfkit-LICENSE.txt", "vfkit license");
const vfkitPin = validateVfkitPin(JSON.parse(readFileSync(fileURLToPath(new URL("../packaging/vfkit.json", import.meta.url)), "utf8")));
try {
  checkBytes(readFileSync(vfkitPath), vfkitPin.binary, "the bundled vfkit");
  checkSignature(vfkitPath, vfkitPin);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
console.log(`✓ job room program and vfkit ${vfkitPin.version}, signed by ${vfkitPin.binary.teamId} with ${vfkitPin.binary.entitlement}`);
const signature = run("codesign", ["-dvvv", appPath]).stderr;
const entitlementResult = run("codesign", ["-d", "--entitlements", ":-", appPath]);
const entitlements = `${entitlementResult.stdout}\n${entitlementResult.stderr}`;
if (!entitlements.includes("com.apple.security.cs.allow-jit")) {
  fail("The signed app is missing the V8 JIT entitlement");
}
console.log(signature.split("\n").filter((line) => /^(Identifier|Authority|TeamIdentifier|Runtime Version)=/.test(line)).join("\n"));

const hasDeveloperId = signature.includes("Authority=Developer ID Application:");
if (process.env.REQUIRE_DEVELOPER_ID === "1" && !hasDeveloperId) {
  fail("A Developer ID Application signature was required but is not present");
}
if (hasDeveloperId || process.env.REQUIRE_NOTARIZED === "1") {
  run("spctl", ["--assess", "--type", "execute", "--verbose=4", appPath]);
}
if (process.env.REQUIRE_NOTARIZED === "1") {
  run("xcrun", ["stapler", "validate", appPath]);
}
// The fuses the after-pack hook set, as they are in the finished app. A release has no CDP test build (above).
console.log(`✓ ${checkPackedFuses(appPath, { platform: "darwin", testCdp: packedAppTestCdp(resources) })}`);

// Reject older otherwise-valid Core packages that do not include Whisper.
// This uses a fresh private Core home and never downloads models or opens a mic.
await runPackagedSmoke(parseSmokeArguments([
  "--resources", join(appPath, "Contents", "Resources"),
]));
console.log("✓ bundled Whisper engine, Core capability and microphone entitlements verified");

// macOS limits Unix-domain socket paths to roughly one hundred bytes. Its
// os.tmpdir() lives below /var/folders/<long per-user token>/..., which makes
// a nested clean HOME plus `.agenc/daemon.sock` exceed that limit and tests a
// filesystem impossibility instead of the packaged app. /tmp resolves to the
// same protected temporary volume while keeping the daemon endpoint short.
const smokeRoot = process.platform === "darwin" ? "/tmp" : tmpdir();
const probeHome = mkdtempSync(join(smokeRoot, "agenc-desktop-core-probe-"));
const appHome = mkdtempSync(join(smokeRoot, "agenc-desktop-app-smoke-"));
const pluginHome = mkdtempSync(join(smokeRoot, "agenc-desktop-plugin-smoke-"));
const probeEnvironment = cleanEnvironment(probeHome, nodeCommand);
const appEnvironment = cleanEnvironment(appHome, nodeCommand);
try {
  const commandOptions = { env: probeEnvironment, cwd: probeHome };
  run(nodeCommand, [
    "--input-type=module",
    "--eval",
    `await import(${JSON.stringify(pathToFileURL(execaEntry).href)})`,
  ], commandOptions);
  console.log("✓ packaged Node resolves execa and its transitive dependencies");
  const version = run(nodeCommand, [agencCommand, "--version"], commandOptions).stdout.trim();
  if (!version.includes(manifest.runtimeVersion)) {
    fail(`Private Core reported ${JSON.stringify(version)}, expected ${manifest.runtimeVersion}`);
  }
  const providers = requireObject(
    parseJsonCommand(nodeCommand, agencCommand, ["providers", "--json"], probeEnvironment),
    "provider inventory",
  );
  requireArray(providers.entries, "provider inventory entries", { nonEmpty: true });
  const installed = requireObject(
    parseJsonCommand(nodeCommand, agencCommand, ["plugin", "list", "--json"], probeEnvironment),
    "installed plugin inventory",
  );
  requireArray(installed.plugins, "installed plugins");
  const catalog = requireObject(parseJsonCommand(
    nodeCommand,
    agencCommand,
    ["plugin", "marketplace", "catalog", "--product", "desktop", "--json"],
    probeEnvironment,
  ), "plugin marketplace catalog");
  const marketplaces = requireArray(catalog.marketplaces, "marketplaces", { nonEmpty: true });
  const catalogPlugins = marketplaces.flatMap((entry) =>
    requireArray(requireObject(entry, "marketplace").plugins, "marketplace plugins"));
  if (catalogPlugins.length === 0) fail("official desktop plugin catalog is empty");
  const skills = requireObject(
    parseJsonCommand(nodeCommand, agencCommand, ["skills", "list", "--json"], probeEnvironment),
    "skill inventory",
  );
  requireArray(skills.skills, "skills", { nonEmpty: true });
  console.log("✓ private Core, providers, plugins, marketplace and skills work with a clean HOME");

  verifyPackagedPluginInstall(nodeCommand, agencCommand, pluginHome);
  console.log("✓ packaged Core installs and inventories an offline Git-backed plugin fixture");

  spawnSync(nodeCommand, [agencCommand, "daemon", "stop"], {
    ...commandOptions,
    encoding: "utf8",
    timeout: 15_000,
  });

  if (arguments_.launch) {
    const executables = readdirSync(join(appPath, "Contents", "MacOS"), {
      withFileTypes: true,
    }).filter((entry) => entry.isFile());
    if (executables.length !== 1) fail("Could not identify the packaged app executable");
    const executable = join(appPath, "Contents", "MacOS", executables[0].name);
    await waitForPackagedReady(
      executable,
      appEnvironment,
      Number(process.env.AGENC_DISTRIBUTION_SMOKE_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
    );
    console.log("✓ packaged app reached runtime readiness=ready with no global agenc");
  }
} finally {
  if (arguments_.launch) {
    // The app owns the daemon it autostarts, but this second, best-effort stop
    // also cleans up if the smoke process was force-killed during teardown.
    spawnSync(nodeCommand, [agencCommand, "daemon", "stop"], {
      env: appEnvironment,
      cwd: appHome,
      encoding: "utf8",
      timeout: 15_000,
    });
  }
  if (arguments_.keepHome) {
    console.log(`Core probe HOME retained: ${probeHome}`);
    console.log(`app smoke HOME retained: ${appHome}`);
    console.log(`plugin smoke HOME retained: ${pluginHome}`);
  } else {
    rmSync(probeHome, { recursive: true, force: true });
    rmSync(appHome, { recursive: true, force: true });
    rmSync(pluginHome, { recursive: true, force: true });
  }
}

console.log("macOS distribution verification passed");
