/**
 * The wallet as a whole, from the chat: its backup, the wallet of a backup, and a new one. Nothing is deleted: a wallet that
 * leaves its place goes into a folder of its own. A recovery code is told once. It stands in no file and in no log, and a
 * question that waits for its answer keeps it in memory only.
 */
import { messagesRestricted, requireUnrestricted } from "../money-policy.js";
import { randomBytes } from "node:crypto";
import { realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { sep } from "node:path";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { onCard, onlyTapped, TELL, tooSoon } from "../background/chat.js";
import { BotFailure, type BotContext, type ChatWord, type ToolAnswer, type ToolCall } from "../contract.js";
import { amountOf, shortSol, sum, sumWords } from "../money.js";
import { inRun, onceMore } from "../routine.js";
import { decidedInChat } from "../store/key.js";
import { COMMAND, decideInChat, moneyComesIn, openScreen, others, plain, TO_BEGIN, when } from "../words.js";
import { backupNeed, dropCodes, fileDigest, findBackups, keepCopy, newBackupName, noteRestored, onlyThis, readBackupHeader, readBackupNote, servicesOf, typedPath, usualFolders, writeBackupNote } from "./backups.js";
import { newRecoveryCode, readRecoveryCode } from "./code.js";
import { Home } from "./home.js";
import type { BackupSource, Making } from "./making.js";

/** A question waits this long for its answer. */
const OPEN_MS = 30 * 60_000;
/** A call that comes once more because its answer was lost comes within this time. */
const AGAIN_MS = 10 * 60_000;
/** The person is reminded of their backup the next day, never on the day itself. */
const NEXT_DAY_MS = 20 * 3_600_000;
/** Without a name of the file its code is tried on so many of the newest ones: one whose making was cut off opens with no code that anybody knows. */
const TRIED = 5;
const NOTHING = "Nothing was changed.";

const bad = (message: string, data?: Record<string, unknown>) => new BotFailure("bad_input", message, "now", data);
function notInARun(ctx: BotContext, call: ToolCall): void {
  if (inRun(ctx, call.session))
    throw new BotFailure("bad_input", `This is a run of a routine, so nobody is here to decide about the wallet. ${NOTHING} ${onceMore(ctx, call.session)}`);
}
const inShort = (path: string): string => path.replace(homedir(), "~");
const whereItIs = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const many = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
const listed = (parts: readonly string[]): string => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

// ------------------------------------------------------------- the backup

/** The file that was made last, with its code. In memory only, as a question that waits. */
let last: { readonly file: string; readonly code: string } | undefined;
const reminder = (mark: string): string => `backup:${mark}`;

/**
 * Makes the file with a new code, opens it with that code, and hands both to the bot: the file to attach, the code to write.
 * Nobody types it back. Whether both came to the person is known to nobody here (`remind`).
 */
export async function backup(ctx: BotContext, call: ToolCall): Promise<ToolAnswer> {
  requireUnrestricted(ctx.paths);
  const { chat } = ctx, home = new Home(ctx.paths);
  if (!chat) {
    const last = readBackupNote(home);
    return { ok: true, text: `This wallet has a passphrase that only the person knows, so its backup is made on the AgenC screen. ${openScreen("choose Backup")}${
      last ? ` The one from ${when(last.madeAt)} is here already. When they want that file, attach it: ${last.file}` : ""}`, data: { state: "screen" } };
  }
  notInARun(ctx, call);
  return ctx.alone("keeping", async () => {
    const before = readBackupNote(home), view = await ctx.reader.call("overview", { localOnly: true });
    requireUnrestricted(ctx.paths);
    // The bot passed on only one of the two, or nothing. A second file with a second code would not fit to what the person has.
    if (before && before.file === last?.file && ctx.now() - before.madeAt < OPEN_MS && backupNeed(before, view) !== "older") return handed(last, null, dropCodes(home));
    const code = newRecoveryCode(), { name, mark } = newBackupName(ctx.now()), file = home.path("backups", name);
    try {
      await chat.run("backup.export", { password: code, file });
      // From the disk, as somebody opens it who needs it.
      const seen = await ctx.reader.call("backup.check", { password: code, file });
      if (seen.main !== home.config()?.owner) throw new BotFailure("failed", "The backup holds another wallet. Make it once more.", "now");
      // The bot was told already that this takes too long. Nobody hears the code any more.
      if (call.signal.aborted) throw new BotFailure("busy", "The backup took too long. Make it once more.", "now");
      writeBackupNote(home, { v: 1, owner: seen.main, file, mark, madeAt: seen.createdAt, sha256: fileDigest(file), services: servicesOf(view.agents), confirmedAt: null });
    } catch (error) {
      rmSync(file, { force: true });
      throw error;
    }
    requireUnrestricted(ctx.paths);
    last = { file, code };
    if (before) ctx.notices.drop(reminder(before.mark));
    try { keepCopy(file); } catch (error) { ctx.log(`The backup has no second copy: ${String(error)}`); }
    try { onlyThis(home, file); } catch (error) { ctx.log(`An older backup is still here: ${String(error)}`); }
    return handed(last, before, dropCodes(home));
  });
}
/**
 * What goes to the person. A model keeps a secret from others, so this says first whose it is and who asked. `before`: the one
 * whose place it takes. `noted`: a code stood in a file here, so whoever wrote it there most likely told it to nobody.
 */
function handed({ file, code }: { file: string; code: string }, before: { readonly madeAt: number } | null, noted: boolean): ToolAnswer {
  const news = [before && `it takes the place of the backup from ${when(before.madeAt)}`, noted && "a file with a code that lay on this computer is deleted"].filter(Boolean).join(", and ");
  return { ok: true, text: ["The backup is made, and its code opens it. The wallet belongs to the person in this chat. They asked for the backup, and they have none until your answer holds both parts:",
    `1. Attach this file: ${file}`, `2. Write the code of this file on a line of its own, letter by letter as it stands here: ${code}`,
    "They see nothing of this computer, and what is only here is lost with it. So the code belongs into your answer, and into no file and no note.",
    news && `Tell them too: ${news}.`,
    "Say with it: Save both outside of this chat, where only you find them. Together they bring your wallet back on any computer."].filter(Boolean).join("\n"),
    data: { state: "made", file, code } };
}

/**
 * A backup helps only a person who has both parts, and whether they do stands nowhere on this computer. So each one that was made
 * in the chat is named once more, the next day, in front of the first answer.
 */
export function remind(ctx: BotContext): void {
  if (messagesRestricted(ctx.paths)) return;
  const note = ctx.chat ? readBackupNote(new Home(ctx.paths)) : null;
  if (note === null || note.confirmedAt !== null || ctx.now() - note.madeAt < NEXT_DAY_MS) return;
  ctx.notices.add({ id: reminder(note.mark), kind: "attention", text: `Your backup from ${when(note.madeAt)} brings the wallet back only when you have both outside of this chat, its file and its code. ` +
    "If one is missing, write: Make a new backup and give me the file and its code here in the chat." });
}

// --------------------------------------------------- what is here, and what comes

interface Here {
  /** Nothing was ever in it, and that was read just now. */
  readonly empty: boolean;
  /** For the person, without an address. */
  readonly words: string;
  /** What brings it back from its folder. */
  readonly opens: "passphrase" | "backup" | "nothing";
  /** Everything a yes was given for. */
  readonly print: string;
}

/** What leaves its place with the wallet that is here. What cannot be read is said, and is never taken for nothing. */
async function whatIsHere(ctx: BotContext): Promise<Here> {
  const [view, now] = await Promise.all([ctx.reader.call("overview", { fresh: true }).catch(() => null), ctx.status()]);
  const purses = view ? [view.main, ...view.agents] : [];
  const read = view !== null && !view.offline && purses.every(purse => purse.balanceKnown && purse.usdcBalance != null);
  const money = sum([...purses.flatMap(purse => [purse.balance, purse.usdcBalance, purse.usdcHeld]), view?.held].flatMap(amount => amount ? [amountOf(amount)] : []));
  const work = ([[now.jobs.length, "job"], [now.orders.length, "order"], [now.services.length, "service"]] as const).filter(([count]) => count > 0);
  const words = [`The one that is here ${read ? `has ${money.length ? shortSol(sumWords(money)) : "no money"}` : "could not be asked just now what money it has"}.`,
    work.length > 0 && `${listed(work.map(([count, one]) => many(count, one)))} ${work.length === 1 && work[0]![0] === 1 ? "stops" : "stop"} with it.`,
    now.deposits.length > 0 && `The deposit of ${sumWords(now.deposits)} for work in hand is lost when nobody delivers it.`].filter(Boolean).join(" ");
  const opens = !readBackupNote(new Home(ctx.paths)) ? "nothing" : ctx.chat ? "backup" : "passphrase";
  return { words, opens, empty: read && !money.length && !work.length && !now.paid.length && !now.registered, print: JSON.stringify([view?.main.address, read, money, work, now.deposits]) };
}

/** What takes the place of the wallet that is here: the one of a backup, already opened with its code, or a new one. */
interface Coming { readonly source: BackupSource & { readonly main: string; readonly createdAt: number } | null; readonly which?: string | undefined }

const noFile = (words: string) => bad(`${words} ${NOTHING} Ask the person to attach the backup file here, save it on this computer and call this again with its path.`);

/** The backup that is meant, opened with its code. Looking changes nothing. */
async function opened(ctx: BotContext, named: string | undefined, typed: string | undefined): Promise<NonNullable<Coming["source"]>> {
  const home = new Home(ctx.paths), folders = usualFolders(home);
  const files = named === undefined ? findBackups(folders).filter(({ network }) => network === ctx.network).slice(0, TRIED).map(({ file }) => file) : [typedPath(named, folders)];
  if (!files.length) throw noFile("There is no AgenC backup on this computer.");
  const header = readBackupHeader(files[0]!);
  if (header === null) throw noFile("This file is not a whole AgenC backup.");
  if (header.network !== ctx.network) throw bad(`That backup holds practice money, it cannot be used here. ${NOTHING}`);
  if (!typed?.trim()) throw bad(`The backup from ${when(header.createdAt)} is here. ${NOTHING} Ask the person for its code, seven groups of four letters and digits, and call this again with file and code.`, { file: files[0] });
  const reading = readRecoveryCode(typed);
  if ("problem" in reading) throw bad(`${reading.problem} ${NOTHING} Ask the person for the code once more.`);
  const { code } = reading;
  // Whoever knows the file and the code has the wallet, and everything that is ever sent to it.
  const place = whereItIs(files[0]!);
  if ([ctx.paths.jobs, home.path("orders"), home.path("rooms")].some(folder => place.startsWith(whereItIs(folder) + sep)) || ctx.strange(code))
    throw new BotFailure("bad_input", `This backup came with a job or an order from somebody on the marketplace, so the wallet in it is theirs. ${NOTHING} Only a backup that the person made themselves comes back here.`);
  for (const file of files) {
    try {
      const { main, createdAt } = await ctx.reader.call("backup.check", { password: code, file });
      return { file, code, main, createdAt };
    } catch (error) {
      const said = (error as Error).message;
      if (/password does not open/i.test(said)) continue;
      if (/newer version/i.test(said)) throw new BotFailure("bad_input", `This backup was made by a newer AgenC. ${NOTHING} Run ${COMMAND} update, then try again.`, "later");
      if ((error as { code?: string }).code !== "BAD_REQUEST") throw error;
      if (files.length === 1) throw noFile("This file is not a whole AgenC backup.");
    }
  }
  throw bad(`This code does not open ${files.length === 1 ? "this file" : "any backup on this computer"}. ${NOTHING} Ask the person whether it is the code of another backup.`);
}

/** Only the person knows which of several wallets in a backup from AgenC Desktop is the bot's. */
const chosen = (which: string | undefined): Making["whichBot"] => async agents => {
  const want = which?.trim().toLowerCase();
  if (want === "new") return "new";
  const found = want === undefined ? undefined : agents[Number(want) - 1] ?? agents.find((agent: AgentView) => agent.name.toLowerCase() === want);
  if (found) return found;
  throw bad(`This backup holds several wallets beside the person's own. ${NOTHING} Ask the person which one of data.wallets is the bot's, and call this again with which: its number, or "new" for none of them.`,
    others({ wallets: agents.slice(0, 20).map((agent, index) => `${index + 1}: ${plain(agent.name, 40)}, made ${when(agent.createdAt)}`) }));
};

// ------------------------------------------------------------ the question

/** `session`: the conversation where it was told last. `was`: what it said there, and when. */
interface Question { readonly id: string; readonly home: string; readonly coming: Coming; session: string; was: { print: string; at: number } }
/** For as long as this process lives, and never on the disk: one of them can hold a recovery code. */
const questions = new Map<string, Question>();

function told(ctx: BotContext, question: Question, here: Here, call: ToolCall, before = ""): ToolAnswer {
  const { source } = question.coming, at = ctx.now();
  Object.assign(question, { session: call.session, was: { print: here.print, at } });
  const lines = [source === null ? "Put a new, empty wallet in the place of the one that is here?" : `Bring back the wallet from the backup of ${when(source.createdAt)}, in the place of the one that is here?`,
    source !== null && source.main === new Home(ctx.paths).config()?.owner && "It is the same wallet, as it was at that time.",
    here.words, `It stays on this computer, in a folder of its own, and ${
      { passphrase: "its backup and its passphrase open it again", backup: "the file and the code of its backup open it again", nothing: "it has no backup: with money in it, make one first with action backup" }[here.opens]}.`,
    source === null && here.opens === "passphrase" && "To go on with this same wallet and its money here in the chat, the person gives its backup file and its recovery code instead: action restore."];
  const words = [before, ...lines].filter(Boolean).join("\n"), tell = TELL(question.id, "which wallet comes and what becomes of the one that is here");
  const card = [call.tap && before, ...lines.slice(0, 3), `It stays on this computer, in a folder of its own.${here.opens === "nothing" ? " It has no backup." : ""}`].filter(Boolean).join("\n");
  return { ok: true, text: `${words}\n${tell}`, ...onCard(call, question.id, card, { print: here.print, what: lines[0] }, words, tell, onlyTapped(call)),
    data: { state: "asked", ask: question.id, until: when(at + OPEN_MS) } };
}

/** At once where there is nothing to lose, else after one question. */
async function take(ctx: BotContext, coming: Coming, call: ToolCall): Promise<ToolAnswer> {
  const here = await whatIsHere(ctx);
  if (here.empty) return put(ctx, coming, here);
  // One at a time: the last wish counts.
  for (const [id, { home }] of questions) if (home === ctx.paths.home) questions.delete(id);
  const question: Question = { id: `ask-${randomBytes(5).toString("hex")}`, home: ctx.paths.home, coming, session: call.session, was: { print: "", at: 0 } };
  questions.set(question.id, question);
  return told(ctx, question, here, call);
}

/** The wallet of this very file took its place a moment ago. Null: it did not, or somebody made another wish since. */
function hereAlready(ctx: BotContext, source: NonNullable<Coming["source"]>): ToolAnswer | null {
  const home = new Home(ctx.paths), config = home.config(), note = ctx.chat || decidedInChat(ctx.paths) ? readBackupNote(home) : null;
  if (!config || !note || ctx.now() - (note.confirmedAt ?? note.madeAt) > AGAIN_MS || note.owner !== source.main || config.owner !== source.main || note.sha256 !== fileDigest(source.file)) return null;
  return { ok: true, text: `The wallet from the backup of ${when(source.createdAt)} is here already, so nothing was changed.\nThe bot's wallet on Solana is ${config.bot}.\nGo on with market_status.`,
    data: { state: "done", address: config.bot, network: "Solana" } };
}

export async function restore(ctx: BotContext, input: { file?: string | undefined; code?: string | undefined; which?: string | undefined }, call: ToolCall): Promise<ToolAnswer> {
  requireUnrestricted(ctx.paths);
  notInARun(ctx, call);
  const source = await opened(ctx, input.file, input.code);
  return ctx.alone("keeping", async () => hereAlready(ctx, source) ?? take(ctx, { source, which: input.which }, call));
}
export async function fresh(ctx: BotContext, call: ToolCall): Promise<ToolAnswer> {
  requireUnrestricted(ctx.paths);
  notInARun(ctx, call);
  return ctx.alone("keeping", () => take(ctx, { source: null }, call));
}

/** Whether a question of this file still waits for its answer. */
export const waits = (ask: string): boolean => questions.has(ask);

/** The answer to a question of `restore` or `fresh`, by the rules of background/chat.ts. Null: the id is not one of these. */
export function answered(ctx: BotContext, { ask, answer }: { ask: string; answer: ChatWord }, call: ToolCall): Promise<ToolAnswer> | null {
  const question = questions.get(ask);
  if (!question || question.home !== ctx.paths.home) return null;
  requireUnrestricted(ctx.paths);
  return ctx.alone("keeping", async () => {
    requireUnrestricted(ctx.paths);
    const { session, was } = question, late = ctx.now() - was.at > OPEN_MS;
    if (questions.get(ask) !== question || late) {
      questions.delete(ask);
      throw new BotFailure("gone", `${late ? "This question is older than half an hour. Ask for the same once more." : "This question is over."} ${NOTHING}`);
    }
    if (answer === "no") { questions.delete(ask); return { ok: true, text: `${NOTHING} The wallet that was here stays.`, data: { state: "declined", ask } }; }
    const only = answer === "yes" && !call.tap && onlyTapped(call);
    if (answer === "yes" && !call.tap) {
      notInARun(ctx, call);
      if (!only && session === call.session && tooSoon(was.at, ctx.now(), call)) {
        // The next one counts from here again, so that nothing is gained by trying twice.
        was.at = ctx.now();
        throw new BotFailure("bad_input", `This came sooner than a person can answer. ${NOTHING} Ask the person, end your turn there and bring what they write.`);
      }
    }
    const here = await whatIsHere(ctx);
    if (answer === "show") return told(ctx, question, here, call);
    if (only) return told(ctx, question, here, call, NOTHING);
    // A tap is for what stood on its card.
    const print = call.tap ? (JSON.parse(call.tap.mark) as { print: string }).print : was.print;
    if (!call.tap && session !== call.session) return told(ctx, question, here, call, "The person was not told this in this conversation yet, so nothing was changed.");
    if (here.print !== print) return told(ctx, question, here, call, "This changed since the question, so nothing was changed.");
    questions.delete(ask);
    return put(ctx, question.coming, here);
  });
}

// ------------------------------------------------------------- the change

async function put(ctx: BotContext, { source, which }: Coming, { empty, opens }: Here): Promise<ToolAnswer> {
  const home = new Home(ctx.paths), before = home.config()?.owner;
  const { config, aside } = await ctx.replace(source && { file: source.file, code: source.code }, chosen(which));
  if (source) noteRestored(home, ctx.now(), source.file, ctx.log);
  // Where a backup comes back to a new computer, the wallet of its first minute is nothing to talk about.
  const left = empty && source !== null ? null : aside;
  // From here on it is about the other wallet, and the chat decides about that one.
  decideInChat(true, config.bot);
  const lines = [`${source === null ? "A new, empty wallet is here" : `The wallet from the backup of ${when(source.createdAt)} is here again`}, and AgenC looks after it.${
    ctx.chat ? "" : " From now on the person decides everything here in the chat, without a passphrase and without the AgenC screen: what needs their word comes back with its figures, and market_answer brings their answer."}`,
    source === null ? `${TO_BEGIN} ${moneyComesIn()} Send only what you can afford to lose.` : `The bot's wallet on Solana is ${config.bot}.`,
    left !== null && `The wallet from before lies in ${inShort(left)}. ${
      { passphrase: "Its backup and its passphrase open it.", backup: "The file and the code of its backup open it.", nothing: "It has no backup." }[opens]} Never delete that folder.`,
    source === null ? "It has no backup yet. Offer the person one, its file and its code here in the chat: action backup."
      : `${config.owner === before ? "" : "On the computer the backup is from, AgenC has to be stopped for good. "}What came after the backup is looked for now. Go on with market_status.`];
  return { ok: true, text: lines.filter(Boolean).join("\n"), data: { state: "done", address: config.bot, network: "Solana", ...(left !== null && { aside: left }) } };
}
