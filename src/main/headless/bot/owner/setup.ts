/** The pages that make a wallet or bring one back. Nothing is called saved before it was opened again from the disk. */
import { homedir } from "node:os";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type BotConfig } from "../contract.js";
import { messagesRestricted, unsupported, withMoneyLock } from "../money-policy.js";
import { when } from "../words.js";
import {
  findBackups, noteRestored, readBackupHeader, typedPath, usualFolders, type FoundBackup,
} from "./backups.js";
import { readRecoveryCode, UNSEEN } from "./code.js";
import { makeWallet, openAgain, type BackupSource, type Making } from "./making.js";
import { Interrupted, type Body, type Ui } from "./pages.js";
import { askPassphrase, newPassphrase } from "./passphrase.js";
import { restoreWaits } from "./restored.js";
import { letters, shortAddress } from "./text.js";

/** A half typed line waits this long for a person who was called away. The first page waits for ever. */
export const PROMPT_IDLE_MS = 12 * 60 * 60_000;

export interface SetupTools {
  readonly ui: Ui;
  /** The four digits of a window that the bot opened. */
  readonly digits: string | null;
  readonly making: Omit<Making, "say" | "whichBot">;
  readonly log: (line: string) => void;
  /** Runs `work` while nothing else of AgenC uses the folder. */
  readonly alone: <T>(work: () => Promise<T>) => Promise<T>;
  /** Finishes what a setup that was cut off left in the folder. */
  readonly tidy: () => Promise<void>;
  /** The wallet was just opened from the disk: the bar above the pages can say so. */
  readonly settled: () => void;
}

/** Why something on this computer did not work, in words for the screen. Details go to the log only. */
export function reason(error: unknown, log: (line: string) => void): string {
  if (error instanceof BotFailure) return error.message;
  log(error instanceof Error ? error.stack ?? error.message : String(error));
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOSPC") return "This computer has no space left. Make some room, then try again.";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "This computer does not let AgenC write its files.";
  return "Something on this computer did not work.";
}

const wrongSecret = (error: unknown): boolean => error instanceof WalletClientError && error.code === "NOT_ALLOWED";
const told = (trouble: string | null): Body => trouble === null ? [] : [{ text: trouble, tone: "alarm" }, ""];

/** Anything on this computer can set up a wallet. Only its passphrase tells whose it is. */
export const NOT_YOURS = "If you did not set this up yourself, do not send money to it.";

/** Only the person's own view tells whether this is the window the bot opened for them. */
export const compare = (digits: string | null): Body => digits === null ? [] :
  [{ text: `Your bot told you four digits in the chat. This window has ${digits}. If they differ, type nothing here.`, tone: "strong" }];

const welcome = (digits: string | null): Body => [
  "Your bot gets a small wallet of its own for work and orders. A second one is yours: only your passphrase can use it. Both stay on this computer.",
  "",
  "Setting up costs nothing and sends nothing. It takes about three minutes. Have pen and paper ready, or your phone's password app.",
  "",
  ...(digits === null ? ["This page waits for you as long as it takes."] : compare(digits)),
];

/** From the first page, or from where an earlier setup was cut off, to a saved wallet. Null when the person leaves it for now. */
export async function setup(tools: SetupTools, notice: string | null = null): Promise<BotConfig | null> {
  const { ui, making } = tools;
  let note = notice;
  for (;;) {
    await tools.tidy();
    const here = making.home.config();
    if (here !== null) {
      // Another window was quicker, and its person saw it confirmed.
      if (making.home.confirmed()) return here;
      const known = await confirmWallet(tools, note);
      if (typeof known !== "string") return known;
      if (known === "") return null;
      note = known;
      continue;
    }
    const pick = await ui.choose<"new" | "back" | "leave">({
      title: "Set up the wallet for your bot",
      body: [...told(note), ...welcome(tools.digits)],
      idleMs: null,
      options: [
        { key: "1", label: "Make a new wallet", value: "new" },
        { key: "2", label: "Bring back a wallet from its backup", value: "back" },
        { key: "3", label: "Not now", value: "leave" },
      ],
    });
    if (pick === "leave") return null;
    const source = pick === "back" ? await chooseBackup(tools) : null;
    if (pick === "back" && source === null) {
      note = null;
      continue;
    }
    const made = await make(tools, source);
    if (typeof made !== "string") return made;
    note = made === "" ? null : made;
  }
}

/** The saved wallet, "" when the person went back, or what went wrong. `over`: in the place of the wallet that is here. */
export async function make(tools: SetupTools, source: BackupSource | null, over = false): Promise<BotConfig | string> {
  const { ui, making, log } = tools;
  const passphrase = await newPassphrase(ui, PROMPT_IDLE_MS);
  if (passphrase === null) return "";
  try {
    const done: string[] = [];
    const say = (line: string) => {
      done.push(line);
      ui.busy(source === null ? "Saving your wallet" : "Bringing your wallet back",
        [...done, "", "Not saved yet. This can take half a minute."]);
    };
    let aside: string | null = null;
    let built = false;
    let config: BotConfig;
    try {
      say("Preparing the folder.");
      config = await tools.alone(async () => {
        making.home.prepare();
        // Another window can have been killed in the middle of the same thing.
        making.home.recover();
        // Another window can have been quicker.
        if (!over && making.home.config() !== null) throw new BotFailure("failed", "There is a wallet here already.");
        const whichBot = async (agents: readonly AgentView[]) => {
          const chosen = await chooseBot(ui, agents);
          say(chosen === "new" ? "Making a wallet for your bot." : `Taking ${letters(chosen.name, 40)} as your bot's wallet.`);
          return chosen;
        };
        const build = () => makeWallet({ ...making, say, whichBot }, passphrase, source);
        // A restored wallet can start automatic upkeep as soon as it opens, before the bot sees its jobs.
        ({ aside } = source === null ? await build() : await withMoneyLock(making.home.paths, () => {
          if (messagesRestricted(making.home.paths))
            throw unsupported("A backup can restart automatic wallet payments. It cannot be restored into this bot.");
          return build();
        }));
        built = true;
        say("Opening it once more from its place.");
        return openAgain(making, passphrase);
      });
    } catch (error) {
      // It is in its place. The setup goes on with the page that settles it.
      if (error instanceof Interrupted) throw error;
      return built ? `It is not confirmed yet: ${reason(error, log)}` : `${reason(error, log)} The wallet was NOT saved. You can try again.`;
    }
    if (source !== null) noteRestored(making.home, making.now(), source.file, log);
    try {
      return await saved(tools, config, source !== null, aside);
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      return `It is not confirmed yet: ${reason(error, log)}`;
    }
  } finally {
    passphrase.fill(0);
  }
}

/** Shown only for a wallet that was just opened from the disk. It stays until a key is pressed. */
async function saved(tools: SetupTools, config: BotConfig, back: boolean, aside: string | null): Promise<BotConfig> {
  const { ui, making } = tools;
  tools.settled();
  await ui.read({
    title: back ? "Saved. Your wallet is back." : "Saved. Your wallet is ready.",
    body: [
      { text: "It was closed and opened again from the disk with your passphrase.", tone: "good" },
      "",
      "Your wallet. To add money, send USDC or SOL on Solana to:",
      { text: config.owner, tone: "strong" },
      "",
      "The bot's wallet. It gets money from you or from its work:",
      { text: config.bot, tone: "strong" },
      ...(aside === null ? [] : ["", `The wallet that was here before is kept in ${aside.replace(homedir(), "~")}.`]),
      ...(back ? ["", { text: "AgenC must not run on the old computer at the same time. Both would act for the same wallet: one takes a job or pays while the other does not know it.", tone: "strong" as const }] : []),
    ],
    idleMs: null,
    next: back ? "Go on" : "Go on to the backup",
  });
  making.home.confirm(making.now());
  return config;
}

/**
 * A wallet is in place, but its owner never saw it confirmed: the window
 * closed, the power went, or the last check failed. Only the passphrase
 * settles it. Starting over keeps the files.
 */
async function confirmWallet(tools: SetupTools, trouble: string | null): Promise<BotConfig | string> {
  const { ui, making, log } = tools;
  let note = trouble;
  for (;;) {
    const pick = await ui.choose<"check" | "over" | "leave">({
      title: "One more check of your wallet",
      body: [
        ...told(note),
        `A wallet was made here on ${when(making.home.config()?.createdAt ?? making.now())}, but you have not seen it confirmed yet.`,
        { text: NOT_YOURS, tone: "strong" as const },
        "",
        "Type the passphrase you chose for it. If it opens, it is yours and all is well. If you never chose one or lost it, start over: the files of this wallet are kept.",
      ],
      idleMs: null,
      options: [
        { key: "1", label: "Type the passphrase", value: "check" },
        { key: "2", label: "Not mine, or lost: put it aside and start over", value: "over" },
        { key: "3", label: "Not now", value: "leave" },
      ],
    });
    if (pick === "leave") return "";
    if (pick === "over") {
      try {
        await tools.alone(async () => making.home.setAside(making.now()));
        return "The unfinished wallet was put aside. Please make a new one.";
      } catch (error) {
        note = reason(error, log);
        continue;
      }
    }
    const passphrase = await askPassphrase(ui, "Your passphrase", ["Type the passphrase you chose for this wallet."], PROMPT_IDLE_MS);
    if (passphrase === null) continue;
    ui.busy("Checking your wallet", ["Opening it from the disk."]);
    try {
      const config = await tools.alone(() => openAgain(making, passphrase));
      return await saved(tools, config, restoreWaits(making.home), null);
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      note = wrongSecret(error) ? "That is not the passphrase of this wallet. Mind capital letters and spaces." : reason(error, log);
    } finally {
      passphrase.fill(0);
    }
  }
}

/** A backup from an older version, or from AgenC Desktop, with several wallets that could be the bot's. */
export function chooseBot(ui: Ui, agents: readonly AgentView[]): Promise<AgentView | "new"> {
  const shown = agents.slice(0, 8);
  return ui.choose<AgentView | "new">({
    title: "Which of these is your bot's wallet?",
    body: ["This backup holds several wallets besides your own. The one you choose works and pays here. The money in the others stays where it is, and AgenC Desktop shows it when you bring the same backup back there."],
    idleMs: PROMPT_IDLE_MS,
    options: [
      ...shown.map((agent, index) => ({ key: String(index + 1), label: `${letters(agent.name, 24)}, ${shortAddress(agent.address)}`, value: agent })),
      { key: "n", label: "None of these: make a new one", value: "new" as const },
    ],
  });
}

/** Which file, and the code that opens it. */
export async function chooseBackup(tools: Pick<SetupTools, "ui" | "making">): Promise<BackupSource | null> {
  const { ui, making } = tools;
  const folders = usualFolders(making.home);
  let trouble: string | null = null;
  for (;;) {
    const found = findBackups(folders).filter((backup) => backup.network === making.network).slice(0, 3);
    const pick: FoundBackup | "again" | "path" | "back" = await ui.choose<FoundBackup | "again" | "path" | "back">({
      title: "Bring back a wallet",
      body: [
        ...told(trouble),
        found.length > 0 ? "These backups are on this computer." : "There is no backup on this computer yet.",
        "To bring one here, attach the file in the chat and write to your bot:",
        { text: "Put this file into the folder ~/.agenc-market/backups", tone: "strong" },
        "Never send the recovery code in the chat. You type it here.",
      ],
      idleMs: PROMPT_IDLE_MS,
      options: [
        ...found.map((backup, index) => ({ key: String(index + 1), label: `Made ${when(backup.createdAt)}, ${shortAddress(backup.main)}`, value: backup })),
        { key: "a", label: "Look again", value: "again" as const },
        { key: "p", label: "Type where the file is", value: "path" as const },
        { key: "b", label: "Back", value: "back" as const },
      ],
    });
    trouble = null;
    if (pick === "back") return null;
    if (pick === "again") continue;
    let file: string;
    if (pick === "path") {
      const answer = await ui.field({
        title: "Where is the backup file?",
        body: ["Type its name or its full path, as your bot tells you.", "", "Example: ~/Downloads/AgenC-KQRT-backup-2026-12-22.agencbackup"],
        label: "File", hidden: false, max: 300, idleMs: PROMPT_IDLE_MS, paste: true, hint: (_length, note) => note ?? "",
      });
      if (answer === null) continue;
      file = typedPath(answer.toString("latin1"), folders);
      const header = readBackupHeader(file);
      if (header === null || header.network !== making.network) {
        trouble = header === null ? `There is no AgenC backup at ${letters(file, 120)}.` : "That backup holds practice money. It cannot be used here.";
        continue;
      }
    } else file = pick.file;
    const code = await askCode(ui);
    if (code !== null) return { file, code };
  }
}

/** The recovery code as the person has it on paper. Its last letters tell a slip before anything is tried. */
async function askCode(ui: Ui): Promise<string | null> {
  let trouble: string | null = null;
  for (;;) {
    const answer = await ui.field({
      title: "The recovery code of this backup",
      body: [
        ...told(trouble),
        `It is on your paper: seven groups of four letters and digits. Capital letters and dashes do not matter. ${UNSEEN}`,
        "",
        "Your old passphrase is not needed. You choose a new one next. Your limits do not come back with it: they are off until you set new ones.",
      ],
      label: "Code", hidden: false, max: 60, idleMs: PROMPT_IDLE_MS, hint: (_length, note) => note ?? "",
    });
    if (answer === null) return null;
    try {
      const reading = readRecoveryCode(answer.toString("latin1"));
      if ("code" in reading) return reading.code;
      trouble = reading.problem;
    } finally {
      answer.fill(0);
    }
  }
}
