/** The command line of AgenC in Grok Bot. Without a word it is the connector that Grok starts. */
import { requireMarketProfile } from "./package/profile.js";
import { existsSync } from "node:fs";
import { BotFailure, type BotConfig } from "./contract.js";
import { botPaths } from "./paths.js";
import { connectBot } from "./channel/client.js";
import { NO_WORD } from "./background/ensure.js";
import type { OpenWallet } from "./background/wallet.js";
import type { Feed } from "./package/release.js";
import { runProcess } from "./background/process.js";
import { serveConnector } from "./connector.js";
import { replaced } from "./programs.js";
import { NOT_RUNNING, NOT_SET_UP, statusWords } from "./status/module.js";
import { decidedInChat } from "./store/key.js";
import { readWhole } from "./store/lines.js";
import { decideInChat } from "./words.js";
import { version } from "../../../../package.json";

const HELP = `agenc-market            the connector for Grok (MCP on standard input and output)
agenc-market owner      for a wallet with a passphrase of your own: setup, limits, requests, money, backup
agenc-market owner --open   the same in a window on the visible display. Everything else is decided in the chat
agenc-market status     what is going on
agenc-market stop       stop AgenC on this computer. Jobs in hand go on at the next start
agenc-market room <job> -- <command>   run a command that sees only the folder of a job, without internet
agenc-market room <job> --packages -- <command>   the same, and it reaches npm, PyPI, GitHub and other package sites
agenc-market version`;

/** Which money and which wallet service: the main network from main.ts, a local chain in tests. */
export interface Setting {
  network: BotConfig["network"];
  open: OpenWallet;
  /** Where a newer version is looked for. Nowhere in a private version. */
  feed?: Feed | null;
  /** Tests only: a wallet may be made without the owner's screen. */
  enroll?: boolean;
  /** Tests only: questions also stand on cards. */
  cards?: boolean;
}

export async function command(args: string[], { network, open, feed, enroll, cards }: Setting): Promise<number> {
  const [word, ...rest] = args;
  const paths = botPaths();
  if (import.meta.agencMarketOnly) requireMarketProfile(paths.home);
  const chat = decidedInChat(paths);
  decideInChat(chat, readWhole<BotConfig>(paths.config)?.bot);
  const say = (text: string) => process.stdout.write(text + "\n");
  switch (word) {
    case undefined:
      await serveConnector({ paths, version, cards, replaced: replaced() });
      return 0;
    case "run": {
      const how = await runProcess({ paths, network, version, feed, open, enroll });
      if (how === "already") say("AgenC is already running.");
      return 0;
    }
    case "status": {
      // It only looks. Whoever asks while nothing runs, such as an update, must not start anything.
      const client = await connectBot(paths, "cli");
      const now = client && await client.call("status", {});
      client?.close();
      const setup = existsSync(paths.config);
      say(rest[0] === "--json" ? JSON.stringify(now ? { ...now, running: true } : { setup, running: false }) : now ? statusWords(now) : setup ? NOT_RUNNING : NOT_SET_UP);
      return 0;
    }
    case "stop": {
      const client = await connectBot(paths, "cli");
      if (!client) { say("AgenC is not running."); return 0; }
      await client.call("stop", {});
      const stopped = await Promise.race([client.closed.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 25_000))]);
      say(stopped ? "AgenC stopped. It is still on this computer and starts again with the next message. agenc-market remove takes it off." : "AgenC is still finishing a step. It stops after it.");
      return stopped ? 0 : 1;
    }
    // Each of these belongs to one module. It is loaded only when it is asked for.
    case "owner":
      // A page would ask for a passphrase that nobody was ever told.
      if (chat && existsSync(paths.config) && rest[0] !== "--state") {
        say("You decide everything in the chat with your bot. There is nothing to do on this screen.");
        return 0;
      }
      return (await import("./owner/screen.js")).openScreen(paths, rest, { network, open });
    case "hand": return (await import("./work/hand.js")).hand(rest);
    case "room": return (await import("./work/room.js")).room(paths, rest);
    case "version": case "--version": say(version); return 0;
    case "help": case "--help": say(HELP); return 0;
    default: say(HELP); return 2;
  }
}

export function runCommand(setting: Setting): void {
  command(process.argv.slice(2), setting).then(code => {
    // A flushed pipe first: the reader may be slow.
    process.stdout.write("", () => process.exit(code));
  }, (error: unknown) => {
    process.stderr.write((error instanceof BotFailure ? error.message : `AgenC stopped: ${(error as Error)?.message ?? error}`) + "\n", unsaid => process.exit(unsaid ? NO_WORD : 1));
  });
}
