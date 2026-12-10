const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { isPublicSource } = require('./public-source.cjs');

async function checkReleaseSource(projectDir) {
  const { assertReleaseSource } = await import('./assert-release-source.mjs');
  assertReleaseSource({ cwd: projectDir });
}

// No second-edition code may reach the public app: out/ is checked before anything is packed, and
// so is public src/ for imports of the second edition's folder. Only the public electron-builder.yml
// uses this hook; the second edition packs with its own configuration. A throwaway build is checked all the same.
async function checkPublicEdition(projectDir) {
  if (isPublicSource(projectDir)) {
    console.log('[public-edition] public source copy: it has no second edition, so there is no edition check');
    return;
  }
  if (!existsSync(join(projectDir, 'src')) && !existsSync(join(projectDir, 'out'))) {
    // Nothing of the app's own to pack. electron-builder then stops on the missing entry file, and
    // afterPack still checks whatever was packed.
    console.log(`[public-edition] ${projectDir} has no src/ or out/, so there is no Desktop code to check`);
    return;
  }
  const { assertPublicEdition } = await import('./check-public-edition.mjs');
  assertPublicEdition({ root: projectDir, defaultOut: true, imports: true });
}

// Read the compiled records before packing. afterPack checks the files that actually shipped.
async function checkPlanSwitch(projectDir) {
  if (!existsSync(join(projectDir, 'out'))) {
    console.log(`[plan-switch] ${projectDir} has no out/, so there is no app whose switch to check`);
    return;
  }
  const { CATALOG_PATH, appPlanPaidJobs, assertCatalogPlanSwitch, assertPackagedPlanSwitch, catalogPlanPaidJobs } = await import('./plan-paid-jobs.mjs');
  const app = appPlanPaidJobs(projectDir);
  assertPackagedPlanSwitch({ app });
  assertCatalogPlanSwitch({ app, catalog: catalogPlanPaidJobs(join(projectDir, CATALOG_PATH)) });
}
exports.checkPlanSwitch = checkPlanSwitch;
exports.checkPublicEdition = checkPublicEdition;

// Every build ships its license files in Resources/legal (resources/legal off macOS): build/legal,
// which electron-builder.yml copies as an extra resource after this hook. They are written here, after
// the vite build and before anything is packed, from the production dependencies this packager is
// about to copy and the packages each vite build recorded. A hook called outside electron-builder
// (no packager behind it) and a project with no out/ to pack write nothing.
async function writeLegalNotices(context) {
  const { info, platform, projectDir } = context.packager;
  if (info === undefined) return;
  if (!existsSync(join(projectDir, "out"))) {
    console.log(`[legal] ${projectDir} has no out/, so there is no app to ship notices with`);
    return;
  }
  const dependencies = typeof info.getNodeDependencyInfo === "function"
    ? await info.getNodeDependencyInfo(platform).value
    : undefined;
  const legal = await import("./write-legal-notices.mjs");
  await legal.writeLegalNotices({
    root: projectDir,
    dependencies,
    // On Linux and Windows electron-builder ships Electron's license (LICENSE.electron.txt) and
    // LICENSES.chromium.html beside the app, and the release hosts install no Electron into
    // node_modules. A Mac app carries neither, so a Mac build must take them from node_modules/electron/dist.
    requireElectronNotices: context.electronPlatformName === "darwin",
    log: line => console.log(`[legal] ${line}`),
  });
}

exports.beforePack = async context => {
  await checkReleaseSource(context.packager.projectDir);
  await checkPlanSwitch(context.packager.projectDir);
  await checkPublicEdition(context.packager.projectDir);
  await writeLegalNotices(context);
};
