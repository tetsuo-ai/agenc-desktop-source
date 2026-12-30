import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ARC, RELAY, LICENSES, TARGET } from "../packaging/bot/messages.mjs";
import { arcRelease, readMessagesBinaries } from "./stage-messages-helper.mjs";

// This flag is a source decision. Never consult the environment or the installed profile.
export function grokEnabled(root) {
  const { grok } = JSON.parse(readFileSync(join(root, "packaging/messages-helper.json"), "utf8"));
  if (typeof grok !== "boolean") throw Error("Set the Grok channel in packaging/messages-helper.json.");
  return grok;
}

// The previous private test edition keeps its own guide and legal notices.
// docs/evidence is excluded from public source exports.
export const grokTexts = enabled => enabled
  ? { guide: "docs/evidence/grok-with-messages/README.md", notice: "docs/evidence/grok-with-messages/NOTICE.md" }
  : { guide: "docs/bot/README.md", notice: "packaging/bot/NOTICE.md" };

// The Grok release channel has one target. Do not select binaries by the build computer's CPU.
export function grokRelease(root) {
  const release = arcRelease(root, TARGET);
  if (!release) throw Error("The Grok package needs the approved Linux x64 Messages helper and licenses.");
  if (release.relay.includes("\nonion-endpoint="))
    throw Error("The Grok helper cannot ship the Desktop onion address.");
  const { expected, source, triple } = release;
  if (triple !== "x86_64-unknown-linux-gnu" || source?.repository !== "tetsuo-ai/agenc-relay-sdk" ||
      ![source.commit, source.serverCommit].every(value => /^[a-f0-9]{40}$/.test(value)))
    throw Error("Invalid Linux x64 Messages source pin.");
  const pins = { target: TARGET, buildSha256: expected.buildSha256, descriptorSha256: expected.descriptorSha256,
    noticesSha256: expected.noticesSha256 };
  const component = {
    type: "application", "bom-ref": `arc@${source.commit}`, name: "arc", version: source.commit,
    hashes: [{ alg: "SHA-256", content: pins.buildSha256 }],
    licenses: [{ expression: "MIT OR Apache-2.0" }],
    externalReferences: [{ type: "vcs", url: `https://github.com/${source.repository}`, comment: source.commit }],
    properties: [{ name: "agenc:licenses", value: LICENSES }],
  };
  return { release, pins, component };
}

export function grokFiles({ release }) {
  const { arc, notices } = readMessagesBinaries(release, TARGET);
  const { source, raw } = release;
  const header = `agenc-relay-cli (${TARGET})\nSDK ${source.commit}\nServer ${source.serverCommit}\n`;
  if (!notices.toString("utf8", 0, header.length).startsWith(header))
    throw Error("Messages licenses do not name the reviewed Linux x64 build.");
  // The headless connector uses the source pin, including the final LF. Only Desktop trims it.
  return { [ARC]: arc, [RELAY]: raw, [LICENSES]: notices };
}

// Scope the installer checks to setup.mjs. The connector imports versions.ts too.
export function grokInstaller(root) {
  const dir = join(root, "src/main/headless/bot/package");
  const template = join(root, "packaging/bot/installer.mjs");
  return { name: "grok-installer", setup(build) {
    build.onResolve({ filter: /^\.\/(?:computer|packageTree|tryParts)\.js$/ }, ({ path, importer }) => {
      const callers = path === "./packageTree.js" ? ["setup.ts", "versions.ts"] : ["main.ts"];
      if (callers.some(file => importer === join(dir, file))) return { path: template };
    });
  } };
}
