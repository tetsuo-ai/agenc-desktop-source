import { join } from "node:path";
import { agyLogin } from "./agy.js";
import { claudeLogin } from "./claude.js";
import { codexLogin } from "./codex.js";
import { ensureHostBinary } from "./binary.js";
import { programEnvironment, setPackagedBuild, setProgramEnv } from "./home.js";
import { findOnPath } from "../../../shared/commandLaunch.js";
import type { HostLogins } from "../paidAgent.js";

export * from "./types.js";
export { dropLegacyLoginHomes } from "./home.js";
export { pinnedBinary } from "./binary.js";
export { ownKeyReaders, readGrokKey, readHermesOwn, hermesOwnFrom, type HermesOwn, type OwnKeyReader } from "./ownKeys.js";

/**
 * The harnesses that use the seller's own login on this computer. Add another harness here.
 * Programs are found the way the Agent list finds them: the seller's own installed one on PATH.
 */
export function hostLogins(rooms: string, packaged: boolean, programEnv?: () => NodeJS.ProcessEnv): Required<HostLogins> {
  setPackagedBuild(packaged);
  if (programEnv) setProgramEnv(programEnv);
  const bin = join(rooms, ".host-bin");
  const own = (name: string) => async () => findOnPath(name, programEnvironment());
  return {
    claude: claudeLogin({ binary: own("claude") }),
    // The pinned Codex first; the seller's own when the pinned one cannot read the seller's store.
    codex: codexLogin({ ownBinary: () => findOnPath("codex", programEnvironment()), binaries: async signal => {
      const list: string[] = [];
      try { list.push(await ensureHostBinary("codex", bin, signal)); } catch { /* the seller's own program is tried next */ }
      signal.throwIfAborted();
      const mine = findOnPath("codex", programEnvironment());
      if (mine && !list.includes(mine)) list.push(mine);
      return list;
    } }),
    agy: agyLogin({ binary: own("agy") }),
  };
}
