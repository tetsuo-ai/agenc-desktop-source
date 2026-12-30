/**
 * The guard is only worth having if it actually refuses. These drive it against
 * throwaway repositories rather than the real checkout.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, mkdir, copyFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "assert-release-source.mjs");

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** An origin with one commit on main, and a clone sitting on it. */
async function repository() {
  const root = await mkdtemp(join(tmpdir(), "agenc-release-source-"));
  const origin = join(root, "origin");
  const clone = join(root, "clone");
  git(root, "init", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, clone);
  git(clone, "config", "user.email", "test@example.com");
  git(clone, "config", "user.name", "Test");
  await writeFile(join(clone, "README.md"), "one\n");
  await mkdir(join(clone, "scripts"));
  for (const file of [".gitignore", "electron-builder.yml", "scripts/assert-release-source.mjs", "scripts/plan-paid-jobs.mjs", "scripts/electron-builder-before-pack.cjs", "scripts/public-source.cjs", "scripts/electron-builder-artifact-hooks.cjs"]) {
    await copyFile(join(projectRoot, file), join(clone, file));
  }
  // Stand in for staging the private runtime. The configured afterPack still owns approval.
  await writeFile(join(clone, "scripts/electron-builder-after-pack.cjs"), "module.exports = async () => {};\n");
  // Stand in for opening the finished installer, which has its own tests. The configured hook still has to ask for it.
  await writeFile(join(clone, "scripts/stage-messages-helper.mjs"), "export const messagesTarget = ({ electronPlatformName }) => electronPlatformName;\nexport const messagesRelease = () => false;\nexport const verifyMessagesHelper = () => {};\n");
  await writeFile(join(clone, "scripts/check-installer-switches.mjs"), "export const checkInstallerMessages = async (file, _, target) => console.log(`Checked ${file} for ${target}`);\n");
  git(clone, "add", ".");
  git(clone, "commit", "--quiet", "-m", "one");
  git(clone, "push", "--quiet", "origin", "main");
  return { root, clone };
}

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const platformPackager = require.resolve("app-builder-lib/out/platformPackager.js");
const builderConfig = require.resolve("app-builder-lib/out/util/config/config.js");

// Exercise electron-builder's actual pre-pack lifecycle with the repository's
// config. Stop at dependency installation, before downloads or native rebuilds.
// Keep relative hook paths intact and run from projectDir, like supported builds.
const hookRunner = `
  require(${JSON.stringify(require.resolve("app-builder-lib"))});
  const { PlatformPackager } = require(${JSON.stringify(platformPackager)});
  const loadConfig = () => require(${JSON.stringify(builderConfig)}).getConfig(process.argv[1], 'electron-builder.yml');

  const packOptions = { outDir: "unused", appOutDir: "unused", platformName: "darwin", arch: 3, platformSpecificBuildOptions: {}, targets: [] };
  const { Packager } = require(${JSON.stringify(require.resolve("app-builder-lib/out/packager.js"))});
  (async () => {
    try {
      // Use the real v26 event registry. The fixture has no app metadata or
      // native dependencies. Stop before either would have to be installed.
      async function configuredBuild() {
        const build = new Packager({ projectDir: process.argv[1] });
        Object.defineProperties(build, { config: { value: await loadConfig() }, appInfo: { value: {} } });
        await build.addPackagerEventHandlers();
        build.installAppDependencies = () => {
          console.log('Reached dependency installation');
          build.cancellationToken.cancel();
        };
        return build;
      }
      const build = await configuredBuild();
      const packager = { projectDir: process.argv[1], info: build, config: build.config, packagerOptions: {} };
      if (process.argv[2] === 'artifact') {
        const disposers = [];
        build.disposeOnBuildFinish = dispose => disposers.push(dispose);
        const finish = async () => { for (const dispose of disposers.splice(0)) await dispose(); };
        const mode = process.argv[3];
        const events = mode === 'overlap' ? await configuredBuild() : build;
        if (mode !== 'prepackaged') {
          // A normal invocation reaches beforePack and approves its own config after packing.
          await PlatformPackager.prototype.doPack.call(packager, packOptions);
          await build.emitAfterPack({ packager });
        }
        if (mode === 'inherited') await finish();
        if (mode !== 'packed') {
          packager.packagerOptions.prepackaged = 'unused';
          await PlatformPackager.prototype.doPack.call(packager, packOptions);
        }
        for (let i = 0; i < 3; i++) {
          await events.emitArtifactBuildStarted({ targetPresentableName: 'dmg', file: 'same.dmg', arch: 3 });
        }
        if (mode === 'packed') {
          packager.platform = { nodeName: 'darwin' };
          await build.emitArtifactBuildCompleted({ packager, file: 'same.dmg' });
        }
        await finish();
        console.log('Reached artifact creation');
      } else {
        await PlatformPackager.prototype.doPack.call(packager, packOptions);
      }
    } finally {
      console.log('Lifecycle finally ran');
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;

for (const entry of ["CLI", "configured beforePack lifecycle", "configured artifactBuildStarted lifecycle"]) {
  function run(cwd, env = {}, callerCwd = cwd, made = "packed") {
    const result = spawnSync(process.execPath, entry === "CLI" ? [script] : ["-e", hookRunner, cwd, entry.includes("artifactBuildStarted") ? "artifact" : "pack", made], {
      cwd: callerCwd,
      encoding: "utf8",
      env: { ...process.env, AGENC_ALLOW_NON_MAIN_BUILD: "", AGENC_CODEX_PLAN_PAID_JOBS: "", ...env },
    });
    if (entry !== "CLI") {
      const reached = entry.includes("artifactBuildStarted") ? /Reached artifact creation/ : /Reached dependency installation/;
      if (result.status === 0) assert.match(result.stdout, reached);
      else assert.doesNotMatch(result.stdout, reached);
      if (result.status === 0 && entry.includes("artifactBuildStarted") && made === "packed") assert.match(result.stdout, /Checked same\.dmg for darwin/);
      assert.match(result.stdout, /Lifecycle finally ran/);
    }
    return result;
  }

  test(`${entry}: a clean checkout of origin/main is allowed`, async () => {
    const { root, clone } = await repository();
    try {
      const result = run(clone);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Release source: origin\/main/);
      assert.equal(result.stdout.split("Release source:").length - 1, 1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  for (const ignored of ["nested Core checkout", "symlinked node_modules"]) {
    test(`${entry}: clean origin/main with ${ignored} is allowed`, async () => {
      const { root, clone } = await repository();
      try {
        if (ignored === "nested Core checkout") {
          git(clone, "init", join(clone, "_private-core-source"));
          await writeFile(join(clone, "_private-core-source", "source.txt"), "private source");
        } else {
          await mkdir(join(root, "dependencies"));
          await symlink(join(root, "dependencies"), join(clone, "node_modules"));
        }
        assert.equal(git(clone, "status", "--porcelain"), "");
        const result = run(clone);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /Release source: origin\/main/);
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }

  if (entry !== "CLI") {
    test(`${entry}: a foreign caller cwd fails closed`, async () => {
      const { root, clone } = await repository();
      try {
        const result = run(clone, {}, root);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Cannot find module/);
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }

  test(`${entry}: a branch ahead of origin/main is refused`, async () => {
    const { root, clone } = await repository();
    try {
      git(clone, "switch", "--quiet", "-c", "feature");
      await writeFile(join(clone, "README.md"), "two\n");
      git(clone, "commit", "--quiet", "-am", "two");
      const result = run(clone);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /not origin\/main/);
      assert.match(result.stderr, /1 ahead/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test(`${entry}: a checkout behind origin/main is refused`, async () => {
    const { root, clone } = await repository();
    try {
      await writeFile(join(clone, "README.md"), "two\n");
      git(clone, "commit", "--quiet", "-am", "two");
      git(clone, "push", "--quiet", "origin", "main");
      git(clone, "reset", "--hard", "--quiet", "HEAD~1");
      const result = run(clone);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /1 behind/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test(`${entry}: an uncommitted change is refused`, async () => {
    const { root, clone } = await repository();
    try {
      await writeFile(join(clone, "README.md"), "dirty\n");
      const result = run(clone);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /uncommitted change/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test(`${entry}: the ChatGPT plan's test-build switch (off) is refused on a release, and said on a test build`, async () => {
    const { root, clone } = await repository();
    try {
      const release = run(clone, { AGENC_CODEX_PLAN_PAID_JOBS: "0" });
      assert.equal(release.status, 1);
      assert.match(release.stderr, /AGENC_CODEX_PLAN_PAID_JOBS=0 would keep the ChatGPT plan from taking paid jobs, which a release keeps on/);
      const test = run(clone, { AGENC_CODEX_PLAN_PAID_JOBS: "0", AGENC_ALLOW_NON_MAIN_BUILD: "1" });
      assert.equal(test.status, 0, test.stderr);
      assert.match(test.stdout, /The ChatGPT plan takes no paid jobs in this build/);
      // On, as a release has it: unset (the default run), or set to anything but 0, such as the old test builds' 1.
      for (const on of ["1", "true"]) {
        const release = run(clone, { AGENC_CODEX_PLAN_PAID_JOBS: on });
        assert.equal(release.status, 0, release.stderr);
        assert.doesNotMatch(release.stdout, /ChatGPT plan/);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  if (entry.includes("artifactBuildStarted")) {
    test(`${entry}: an installer of a prepackaged app, which this build did not pack or check, is refused on a release`, async () => {
      const { root, clone } = await repository();
      try {
        const release = run(clone, {}, clone, "prepackaged");
        assert.equal(release.status, 1);
        assert.match(release.stderr, /This build must pack and check the app/);
        const test = run(clone, { AGENC_ALLOW_NON_MAIN_BUILD: "1" }, clone, "prepackaged");
        assert.equal(test.status, 0, test.stderr);
        assert.match(test.stdout, /Do not publish this/);
      } finally { await rm(root, { recursive: true, force: true }); }
    });

    test(`${entry}: an overlapping prepackaged invocation cannot use an active invocation's approval`, async () => {
      const { root, clone } = await repository();
      try {
        const release = run(clone, {}, clone, "overlap");
        assert.equal(release.status, 1);
        assert.match(release.stderr, /This build must pack and check the app/);
      } finally { await rm(root, { recursive: true, force: true }); }
    });

    test(`${entry}: a prepackaged build after one that packed and checked its own app does not inherit its approval`, async () => {
      const { root, clone } = await repository();
      try {
        const release = run(clone, {}, clone, "inherited");
        assert.equal(release.status, 1);
        assert.match(release.stderr, /This build must pack and check the app/);
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }

  test(`${entry}: the escape hatch is explicit and says not to publish`, async () => {
    const { root, clone } = await repository();
    try {
      git(clone, "switch", "--quiet", "-c", "feature");
      await writeFile(join(clone, "README.md"), "two\n");
      git(clone, "commit", "--quiet", "-am", "two");
      const result = run(clone, { AGENC_ALLOW_NON_MAIN_BUILD: "1" });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Do not publish this/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}
