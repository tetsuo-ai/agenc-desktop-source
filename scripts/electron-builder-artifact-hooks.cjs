const { rm } = require("node:fs/promises");
const { join } = require("node:path");
const stageAfterPack = require("./electron-builder-after-pack.cjs");

// electron-builder loads this config factory once per invocation. Its start event has no
// packager, but its afterPack and completion events identify the build that owns the artifact.
module.exports = ({ projectDir }) => {
  let checkedBuild;
  // Target options take precedence over platform and global artifact names.
  const testName = '${productName}-${version}-${os}-${arch}-test.${ext}';
  const testTargets = process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1"
    ? Object.fromEntries(["nsis", "deb", "appImage", "dmg", "mac", "snap"].map(target => [target, { artifactName: testName }]))
    : {};
  return {
    ...testTargets,
    async afterPack(context) {
      await stageAfterPack(context);
      const build = context.packager.info;
      if (checkedBuild === build) return;
      checkedBuild = build;
      build.disposeOnBuildFinish(async () => { checkedBuild = undefined; });
    },

    async artifactBuildStarted() {
      if (checkedBuild) return;
      const { assertReleaseSource } = await import("./assert-release-source.mjs");
      assertReleaseSource({ cwd: projectDir });
      if (process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1") {
        throw new Error("This build must pack and check the app. Use --prepackaged only with AGENC_ALLOW_NON_MAIN_BUILD=1 for a throwaway build.");
      }
    },

    async artifactBuildCompleted({ packager, file }) {
      if (checkedBuild && checkedBuild === packager.info) return;
      // Prepackaged builds skip afterPack. The completion event gives us their input before
      // builder reports the installer. Remove a failed throwaway installer from its output.
      try {
        const input = packager.packagerOptions.prepackaged;
        if (!input || process.env.AGENC_ALLOW_NON_MAIN_BUILD !== "1") throw new Error("this build did not check the app");
        const resources = packager.platform.nodeName === "darwin" ? join(input, "Contents", "Resources") : join(input, "resources");
        const { checkPackedPlanSwitch } = await import("./plan-paid-jobs.mjs");
        const { checkStagedJobRoom } = await import("./stage-job-room.mjs");
        checkStagedJobRoom(resources, checkPackedPlanSwitch(resources));
      } catch (error) {
        await rm(file, { force: true });
        throw error;
      }
    },
  };
};
