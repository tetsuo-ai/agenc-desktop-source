// The Grok setup bundle resolves the ordinary installer's checks through this template.
// Keep its checksum, ownership, release, version switching and removal logic intact.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compareVersions } from "../../src/main/updateManifest.ts";
import { tryParts as testPrograms } from "../../src/main/headless/bot/package/tryParts.ts";
import { checkComputer as checkSystem } from "../../src/main/headless/bot/package/computer.ts";
import { BUILD, verifyPackage as verifyTree } from "../../src/main/headless/bot/package/packageTree.ts";
import { readCreated } from "../../src/main/headless/bot/store/lines.ts";
import { placesIn } from "../../src/main/headless/bot/package/places.ts";
import { checkFiles, LICENSES, TARGET } from "./messages.mjs";

export { thisComputer, checkLines } from "../../src/main/headless/bot/package/computer.ts";
export { LAUNCHER, MARKER, PACKAGE_FOLDER } from "../../src/main/headless/bot/package/packageTree.ts";

const stat = path => lstatSync(path, { throwIfNoEntry: false });
function supported() {
  return `${process.platform}-${process.arch}` === TARGET;
}

export function verifyPackage(folder) {
  const version = verifyTree(folder);
  const { messages } = JSON.parse(readFileSync(join(folder, BUILD), "utf8"));
  if (messages === undefined && compareVersions(version, __AGENC_MARKET_VERSION__) < 0 &&
      !stat(join(folder, "agenc-messages")) && !stat(join(folder, LICENSES))) {
    // Pre-Messages connectors cannot keep a chat that has read a message out of Market.
    const path = join(placesIn().state, "messages");
    const dir = stat(path);
    if (dir && (!dir.isDirectory() || readdirSync(path).some(name => {
      if (name === "restricted" || name === "requires-id" || name.startsWith("bound-")) return true;
      // A chat may be reserved for Messages before the first contact is allowed.
      if (!name.startsWith("chat-")) return false;
      return !/^chat-[0-9a-f]{16}$/.test(name) || readCreated(join(path, name)) !== "market";
    })))
      throw Error("That version cannot keep your Messages chats separate from Market.");
    return version;
  }
  // Other versions have their own pins covered by the signed archive and its checksums.
  if (version === __AGENC_MARKET_VERSION__ && !isDeepStrictEqual(messages, __AGENC_GROK_MESSAGES__))
    throw Error("The Messages files do not match this version of AgenC.");
  checkFiles(folder, messages);
  return version;
}

function starts(folder) {
  const result = spawnSync(join(folder, "agenc-messages", "arc"), ["--version"], {
    cwd: folder, env: { LANG: "C" }, timeout: 3000, killSignal: "SIGKILL",
    maxBuffer: 1024, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  return !result.error && result.status === 0 && /^arc [0-9]+\.[0-9]+\.[0-9]+$/.test(result.stdout.trim());
}

// Only run the helper where setup already starts the verified candidate.
// Inspecting another installed version must never start its programs.
export async function tryParts(node, folder) {
  const tools = await testPrograms(node, folder);
  if (supported() && stat(join(folder, "agenc-messages")) && !starts(folder))
    throw Error("The Messages helper could not start.");
  return tools;
}

export async function checkComputer(computer, folder = import.meta.dirname) {
  const findings = await checkSystem(computer);
  try {
    checkFiles(folder, __AGENC_GROK_MESSAGES__);
    if (!supported()) {
      findings.push({ id: "messages", works: true, line: "Messages needs Linux x64. Market can run without Messages.", help: [] });
      return findings;
    }
    if (!starts(folder)) {
      findings.push({ id: "messages", works: false, line: "The Messages helper could not start.",
        help: ["Messages needs Linux x64 with glibc 2.34 or later. Check your system version."] });
      return findings;
    }
    findings.push({ id: "messages", works: true, line: "Messages files verified", help: [] });
  } catch {
    findings.push({ id: "messages", works: false, line: "Messages files could not be verified",
      help: ["Run the AgenC installer again on Linux x64."] });
  }
  return findings;
}
