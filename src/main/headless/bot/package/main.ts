/** The installer's own commands: `agenc-market --check`, `update` and `remove`, and what the installer itself calls. */
import { requireMarketProfile } from "./profile.js";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { thisComputer as windowSystem } from "../owner/windows.js";
import { botPaths } from "../paths.js";
import { backgroundOf } from "./background.js";
import { checkComputer, checkLines, thisComputer } from "./computer.js";
import { placesIn, type Places } from "./places.js";
import type { Feed } from "./release.js";
import { alreadyInstalled, finish, goBack, install, installFile, remove, update, type Said, type Setup } from "./setup.js";
import { tryParts } from "./tryParts.js";

// Set by scripts/build-bot-market.mjs.
declare const __AGENC_MARKET_VERSION__: string;
declare const __AGENC_RELEASE_FEED__: Feed | null;

const HELP = `AgenC Market ${__AGENC_MARKET_VERSION__} for Grok Bot

If your shell does not find the name, type ~/.local/bin/agenc-market

  agenc-market                 the connector Grok starts for the chat
  agenc-market status          what is going on
  agenc-market stop            stop AgenC, jobs in hand go on at the next start
  agenc-market --check         what works on this computer
  agenc-market update          get the newest version
  agenc-market update --back   use the version before
  agenc-market remove          remove the program, the wallet stays
  agenc-market room <job> -- <command>   run a command that sees only that job's folder
  agenc-market room <job> --packages -- <command>   the same with npm, PyPI, GitHub
                               and other package sites
  agenc-market owner --open    the AgenC screen in a window. Only for a wallet with a
                               passphrase of your own, all others are for the chat

Guide: ${__AGENC_RELEASE_FEED__ === null ? join(placesIn(homedir()).current, "README.md") : "https://agenc.ag/desktop/agents.md#grok-bot"}
`;

function setupOf(places: Places): Setup {
  return {
    places, feed: __AGENC_RELEASE_FEED__, node: process.execPath,
    background: backgroundOf(places, process.execPath),
    tryParts: folder => tryParts(process.execPath, folder),
    // The setup writes this file last, so a wallet without it was never shown to anybody.
    hasWallet: () => existsSync(botPaths(places.state).config),
    keepsPassphrase: () => existsSync(botPaths(places.state).ownerKey),
    tell: line => { process.stdout.write(line + "\n"); },
  };
}

async function run(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  const is = (name: string, ...options: string[]) => command === name && rest.length === options.length && options.every((o, i) => rest[i] === o);
  const print = (text: string) => process.stdout.write(text.endsWith("\n") ? text : text + "\n");
  const say = ({ ok, lines }: Said) => { print(lines.join("\n")); return ok ? 0 : 1; };

  if (is("--version")) { print(__AGENC_MARKET_VERSION__); return 0; }
  if (is("--help") || is("help")) { print(HELP); return 0; }
  const setup = setupOf(placesIn(homedir()));
  if (import.meta.agencMarketOnly) requireMarketProfile(setup.places.state);
  if (is("--check") || is("--check", "--json")) {
    const findings = await checkComputer(thisComputer(setup.places, windowSystem()));
    if (rest.length > 0) print(JSON.stringify({ version: __AGENC_MARKET_VERSION__, works: findings.every(f => f.works), findings }));
    else print(checkLines(__AGENC_MARKET_VERSION__, findings).join("\n"));
    return findings.every(finding => finding.works) ? 0 : 1;
  }
  if (is("update")) return say(await update(setup));
  if (is("update", "--back")) return say(await goBack(setup));
  if (is("remove")) return say(await remove(setup));
  if (is("remove", "--with-open-work")) return say(await remove(setup, true));

  // Below here only the installer and the command call.
  if (command === "installed" && rest.length === 2) {
    const done = alreadyInstalled(setup, rest[0]!, rest[1]!);
    return done === null ? 3 : say(done);
  }
  if (command === "install" && rest.length === 2) return say(await install(setup, rest[0]!, rest[1]!));
  if (command === "install-file" && rest.length === 2) return say(await installFile(setup, resolve(rest[0]!), rest[1]!));
  if (is("finish")) {
    if (await finish(setup)) return 0;
    process.stderr.write("AgenC is being updated or removed right now. Try again in a minute.\n");
    return 1;
  }
  process.stderr.write(HELP);
  return 2;
}

/** A refusal of the system in words. Every other error here is a sentence already. */
function words(error: unknown): string {
  const { code = "", errcode = 0 } = (error ?? {}) as { code?: string; errcode?: number };
  // The lock is a small database. Its own numbers: 13 full, 8 read only, 14 cannot be opened.
  const lock = errcode & 0xff;
  if (["ENOSPC", "EDQUOT"].includes(code) || lock === 13) return "This computer has no space left. Make some room, then run this again.";
  if (["EACCES", "EPERM", "EROFS"].includes(code) || lock === 8 || lock === 14) return "This computer does not let AgenC change its files in your home folder.";
  return error instanceof Error ? error.message : "Something went wrong.";
}

process.umask(0o077);
run(process.argv.slice(2)).then(
  code => { process.exitCode = code; },
  (error: unknown) => {
    process.stderr.write(`AgenC: ${words(error)}\n`);
    process.exitCode = 1;
  },
);
