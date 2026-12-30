"use strict";

// Private directory builds only. Inherit Desktop's source, edition, notices, staging and fuse hooks.
// Keep the public config closed even when a previous build left private files in out/.
const { lstatSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { messagesPilot, checkMessagesStage, checkMessagesAssets, verifyAppleSignature } = require("./messages-pilot.ts");

function checkStage(projectDir, pilot, testCdp) {
  for (const target of ["main", "renderer"]) {
    const path = join(projectDir, "out", target, "build-switches.json");
    const record = JSON.parse(readFileSync(path, "utf8"));
    if (record.schemaVersion !== 1 || record.testBuild !== true || record.testCdp !== testCdp)
      throw Error("Messages requires matching throwaway build and debugging settings.");
  }
  checkMessagesStage(projectDir, pilot.pins);
}

// Electron launches the unpacked helper. Verify it and the compiled pins again
// on the final app, after the owner has signed the outer bundle.
function checkPackage(projectDir, resources, pilot, stageNotices) {
  const unpacked = join(resources, "app.asar.unpacked");
  checkMessagesAssets(unpacked, pilot.pins);
  const archive = join(resources, "app.asar");
  const asar = require("@electron/asar");
  asar.uncache(archive);
  for (const file of ["out/main/index.js", "out/preload/messages.cjs", "out/renderer/messages.html",
    "out/main/build-switches.json", "out/renderer/build-switches.json"]) {
    if (!asar.extractFile(archive, file).equals(readFileSync(join(projectDir, file))))
      throw Error("The packaged Messages entry differs from its stage.");
  }
  if (pilot.review) {
    const { team, notices } = pilot.review;
    if (team) verifyAppleSignature(join(unpacked, "out/main/messages-assets/arc"), team);
    const legal = join(resources, "legal");
    const file = join(legal, "ARC-LICENSES.txt");
    if (!lstatSync(legal).isDirectory()) throw Error("Missing packaged legal directory.");
    if (stageNotices) writeFileSync(file, notices, { mode: 0o644, flag: "wx" });
    if (!lstatSync(file).isFile() || !readFileSync(file).equals(notices))
      throw Error("Packaged Messages notices differ.");
  }
}

module.exports = ({ projectDir }) => {
  const pilot = messagesPilot(projectDir);
  if (!pilot) throw Error("The private Messages build is disabled.");
  const testCdp = require("./plan-paid-jobs.mjs").testCdpEnabled();
  return {
    extends: "./electron-builder.yml",
    files: [
      "out/main/messages-assets/arc",
      "out/main/messages-assets/relay.txt",
      "out/preload/messages.cjs",
      "out/renderer/messages.html",
      "out/renderer/assets/messages-*.{js,css}",
    ],
    // Do not re-sign a reviewed native helper. A signature changes its pinned bytes.
    mac: { identity: null, notarize: false },
    afterExtract({ arch, electronPlatformName, packager, targets }) {
      const cpu = typeof arch === "string" ? arch : require("builder-util").Arch[arch];
      if (electronPlatformName !== process.platform || cpu !== process.arch ||
          targets.some(target => target.name !== "dir") || packager.config.asar === false)
        throw Error("Messages requires a native directory build with ASAR.");
      checkStage(projectDir, pilot, testCdp);
      packager.info.onAfterPack(({ appOutDir, packager }) => {
        checkPackage(projectDir, packager.getResourcesDir(appOutDir), pilot, true);
      });
    },
  };
};

module.exports.verify = (projectDir, app) => {
  const pilot = messagesPilot(projectDir);
  if (!pilot?.review) throw Error("Final verification requires an approved helper manifest.");
  checkStage(projectDir, pilot, require("./plan-paid-jobs.mjs").testCdpEnabled());
  if (pilot.review.team) verifyAppleSignature(app, pilot.review.team);
  const resources = join(app, pilot.review.team ? "Contents/Resources" : "resources");
  checkPackage(projectDir, resources, pilot, false);
  const { validateDesktopUpdateSource, DESKTOP_UPDATE_TARGETS, DESKTOP_UPDATE_SOURCE_FILE } = require("./desktop-update-source.mjs");
  const source = JSON.parse(readFileSync(join(resources, DESKTOP_UPDATE_SOURCE_FILE), "utf8"));
  validateDesktopUpdateSource(source);
  if (source.kind !== "test" || source.signingPublicKey !== null ||
      !DESKTOP_UPDATE_TARGETS.every(target => source.feeds[target] === null) ||
      ["app-update.yml", "package-type"].some(name => lstatSync(join(resources, name), { throwIfNoEntry: false })))
    throw Error("Messages requires disabled updates.");
};
