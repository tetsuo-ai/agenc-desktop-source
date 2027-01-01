const { existsSync, readFileSync } = require("node:fs");
const { rm } = require("node:fs/promises");
const { join } = require("node:path");
const stageAfterPack = require("./electron-builder-after-pack.cjs");

async function prepareMessages(context) {
  const { projectDir } = context.packager;
  // The final target is known here, before builder reads the file filters.
  const { messagesTarget, messagesRelease } = await import("./stage-messages-helper.mjs");
  const target = messagesTarget(context);
  if (messagesRelease(projectDir, target)) {
    const files = context.packager.config.files[0].filter;
    files.push("out/preload/messages.cjs", "out/renderer/messages.html", "out/renderer/assets/messages-*.{js,css}");
  } else if (["snap", "win32-x64", "darwin-x64"].includes(target) &&
      existsSync(join(projectDir, "out/renderer/messages.html"))) {
    // snap:prepare and dist:win can start with a native Linux bundle. Rebuild
    // the shell as well as the entries, then check the new bundles and notices.
    require("node:child_process").execFileSync(process.execPath,
      [join(projectDir, "node_modules/electron-vite/bin/electron-vite.js"), "build", "--mode", target],
      { cwd: projectDir, stdio: "inherit" });
    await require("./electron-builder-before-pack.cjs").beforePack(context);
  }
}

// electron-builder loads this config factory once per invocation. Its start event has no
// packager, but its afterPack and completion events identify the build that owns the artifact.
module.exports = ({ projectDir }) => {
  // The isolated pilot supplies its own afterExtract hook.
  const pin = join(projectDir, "packaging/messages-helper.json");
  const shipMessages = existsSync(pin) && JSON.parse(readFileSync(pin, "utf8")).ship === true;
  let checkedBuild;
  // Check each packed app again after signing, before an installer reads it.
  let checks = [];
  // Target options take precedence over platform and global artifact names.
  const testName = '${productName}-${version}-${os}-${arch}-test.${ext}';
  const testTargets = process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1"
    ? Object.fromEntries(["nsis", "deb", "appImage", "dmg", "mac", "snap"].map(target => [target, { artifactName: testName }]))
    : {};
  return {
    // A global protocol also registers AppImages. Give only the installed
    // Debian release a handler. Builder appends %U after the switch terminator.
    ...(shipMessages && process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1" &&
      process.env.AGENC_TEST_CDP !== "1" && { deb: { mimeTypes: ["x-scheme-handler/agenc"], executableArgs: ["--"] } }),
    ...testTargets,
    ...(shipMessages && { afterExtract: prepareMessages }),
    async afterPack(context) {
      const staged = await stageAfterPack(context);
      if (staged?.checkFuses) checks.push(staged.checkFuses);
      if (staged?.messages) {
        const { verifyMessagesHelper } = await import("./stage-messages-helper.mjs");
        checks.push(() => verifyMessagesHelper(staged.messages));
      }
      const build = context.packager.info;
      if (checkedBuild === build) return;
      checkedBuild = build;
      build.disposeOnBuildFinish(async () => { checkedBuild = undefined; checks = []; });
    },

    async artifactBuildStarted() {
      if (checkedBuild) {
        for (const check of checks) check();
        return;
      }
      const { assertReleaseSource } = await import("./assert-release-source.mjs");
      assertReleaseSource({ cwd: projectDir });
      if (process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1") {
        throw new Error("This build must pack and check the app. Use --prepackaged only with AGENC_ALLOW_NON_MAIN_BUILD=1 for a throwaway build.");
      }
    },

    async artifactBuildCompleted({ packager, file, arch }) {
      const { messagesTarget, verifyMessagesHelper } = await import("./stage-messages-helper.mjs");
      const { checkInstallerMessages } = await import("./check-installer-switches.mjs");
      const target = messagesTarget({ electronPlatformName: packager.platform.nodeName, arch });
      if (checkedBuild && checkedBuild === packager.info)
        return checkInstallerMessages(file, projectDir, target);
      // Prepackaged builds skip afterPack. The completion event gives us their input before
      // builder reports the installer. Remove a failed throwaway installer from its output.
      try {
        const input = packager.packagerOptions.prepackaged;
        if (!input || process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1") throw new Error("this build did not check the app");
        const resources = packager.platform.nodeName === "darwin" ? join(input, "Contents", "Resources") : join(input, "resources");
        const { checkPackedPlanSwitch, packedAppTestCdp } = await import("./plan-paid-jobs.mjs");
        const { checkStagedJobRoom } = await import("./stage-job-room.mjs");
        const { checkPackedFuses, fuseTarget } = await import("./electron-fuses.mjs");
        checkStagedJobRoom(resources, checkPackedPlanSwitch(resources));
        verifyMessagesHelper({projectRoot:projectDir, target, resourcesDirectory:resources});
        await checkInstallerMessages(file, projectDir, target);
        const platform = packager.platform.nodeName;
        checkPackedFuses(fuseTarget(input, platform, packager), { platform, testCdp: packedAppTestCdp(resources) });
      } catch (error) {
        await rm(file, { force: true });
        throw error;
      }
    },
  };
};
