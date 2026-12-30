/**
 * The background part: one per account. It owns the wallet service, keeps what happened, and answers the connectors and
 * the owner's screen. It can read, say no and switch off. What spends or widens anything is checked by the wallet
 * service, against the limits or against the passphrase that comes with that one call.
 *
 * A wallet that is looked after in the chat has a passphrase that AgenC made and keeps (store/key.ts). The first tool of a
 * chat makes such a wallet, so nobody has to open this computer. Then the person's own answer opens it (chat.ts).
 */
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TransferQuote } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { SeenService, WalletEvent, WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import {
  BotFailure, GUARD_CAPABILITIES, MAX_NOTICE_IDS, NoAnswer, sleptIn, TOOL_MS, type BotConfig, type BotContext, type BotModule, type BotPaths, type BotStatus, type ChannelMethod, type ChatDesk,
  type ChannelMethods, type Finality, type GuardMethod, type GuardMethods, type LimitsView, type OwnerRun, type OwnerState, type Pace, type ToolAnswer, type ToolCall,
} from "../contract.js";
import { checkSolanaConnection, connectionFromInput } from "../../../market/marketConnection.js";
import { allowed, type Caller } from "../channel/server.js";
import { answerOf, failed } from "../answers.js";
import { MODULES, runTool, toolsOf } from "../registry.js";
import { moneyReady, sendReserved, walletCall } from "./money.js";
import { MESSAGES_LIMITS, requireMarketChat, messagesRestricted, requireUnrestricted, reserveMoney, transferCosts, unsupported, walletLifetime, withMoneyLock } from "../money-policy.js";
import { routineActive, runGoesOn } from "../routine.js";
import { FirstAnswer } from "./first-answer.js";
import { watchFull } from "./full.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { Home } from "../owner/home.js";
import { backupNeed, readBackupNote } from "../owner/backups.js";
import { waits as walletWaits } from "../owner/keeping.js";
import { offered } from "../owner/limits.js";
import { BOT_SCOPE, makeWallet, type Making } from "../owner/making.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { prepareFolders } from "../paths.js";
import type { Feed } from "../package/release.js";
import { nodeCommand, serviceFile } from "../programs.js";
import { holdsKey, KEY_INSIDE, textsIn } from "../secrets.js";
import { decidedInChat, keysHere, makeKey, makeOwnerKey, readKey, readOwnerKey } from "../store/key.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { noticeOf, openNotices } from "../store/notices.js";
import { askDesk } from "./asks.js";
import { openChat } from "./chat.js";
import { watchReleases } from "./newer.js";
import { openPresence } from "./presence.js";
import { watchReceipts } from "./receipts.js";
import { connectionInfo } from "./service.js";
import { collectStatus } from "./status.js";
import { inFiles, Strangers } from "../strangers.js";
import { COMMAND, decideInChat, inChat, notRead, quoted } from "../words.js";
import { warned } from "../work/asksForKeys.js";
import { Journal } from "../work/journal.js";
import { goingOn } from "../work/room.js";
import type { OpenWallet, WalletLink } from "./wallet.js";

export interface BackgroundDeps {
  paths: BotPaths;
  network: BotConfig["network"];
  version: string;
  /** The release page of this version. A private one has none. */
  feed?: Feed | null | undefined;
  open: OpenWallet;
  modules?: readonly BotModule[];
  now?(): number;
  log?(line: string): void;
  /** Tests only: asks a Solana connection which network it serves. */
  checkConnection?: typeof checkSolanaConnection;
  /** Tests only: `owner.enroll` makes a wallet without the owner's screen. */
  enroll?: boolean;
  /** The wallet service's program, for its `restore`. */
  program?: readonly string[];
  /** Tests only: how long quick and slow are. */
  quickMs?: number;
  lockedMs?: number;
  slowMs?: number;
}

export interface Background {
  handle(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown>;
  /** Null until setup is complete and the wallet service answers. */
  context(): BotContext | null;
  /** Resolves once the wallet service answered for the first time, whatever came of it. */
  readonly opened: Promise<void>;
  tick(): Promise<void>;
  woke(gapMs: number): Promise<void>;
  /** Every few seconds, for what has no hurry. */
  beat(): Promise<void>;
  /** An owner's screen came or went. */
  screens(count: number): void;
  /** True while somebody or something needs this process. */
  needed(): boolean;
  stop(): Promise<void>;
  /** Resolves when it stopped, whoever asked for it. */
  readonly ended: Promise<void>;
}

/** One method of the guard. Its types are ours until the client that Desktop carries has them. */
export function guard<M extends GuardMethod>(client: WalletClient, method: M, params: GuardMethods[M]["params"]): Promise<GuardMethods[M]["result"]> {
  return client.call(method as unknown as WalletMethod, params as never) as Promise<never>;
}

/** Short at first: a killed wallet service needs a moment to let go of its folder. */
const RETRY_MS = [300, 700, 1_500, 3_000, 5_000, 15_000, 60_000];
/** In the middle of a payment it needs longer than one try. After this time it is another program that has the wallet. */
const LOCKED_MS = 45_000;
/** The answer of a call that replaced the wallet goes out first. */
const LEAVE_MS = 200;
/** How long a tool call waits for the wallet service to open. */
const FIRST_ANSWER_MS = 25_000;
/** So long an answer waits for what others did meanwhile, and whoever writes again within this time hears what the background part finds by itself. */
const LOOK_MS = 12_000, LOOK_AGAIN_MS = 60_000;
/** Without a look for this long nobody was here. */
const SLEPT_MS = 10 * 60_000;
/** The step that was called keeps at least this much of the call. */
const FOR_THE_STEP_MS = 28_000;
const RESUME_WORK = "Let your bot work on this computer again";
const STARTING = () => new BotFailure("starting", "AgenC is starting. Try again in a few seconds.", "later");
/** The person's own tap on a card, as the connector brings it (cards.ts). */
function tapOf(value: unknown): ToolCall["tap"] {
  const { mark, ms } = (value ?? {}) as { mark?: unknown; ms?: unknown };
  return typeof mark === "string" && mark.length <= 8_192 ? { mark, ...(typeof ms === "number" && { ms }) } : undefined;
}
const text = (value: unknown, what: string, max = 8_192): string => {
  if (typeof value !== "string" || !value || value.length > max) throw new BotFailure("bad_input", `The ${what} is missing.`);
  return value;
};

/** The key that opens the bot's wallet. Made once. Without it an existing wallet cannot be opened by anybody. */
export function machineKey(paths: BotPaths): string {
  const saved = readKey(paths.machineKey);
  if (saved !== null) return saved;
  const present = (file: string) => {
    try { lstatSync(file); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new BotFailure("failed", "Cannot check the bot's wallet storage. Check access and try again.");
    }
  };
  if (present(paths.config) || present(paths.ownerKey) ||
      (present(paths.wallet) && readdirSync(paths.wallet, { recursive: true }).some(file => String(file).endsWith("vault.json"))))
    throw new BotFailure("failed", "The key file of the bot's wallet is missing. Restore the backup.");
  try { return makeKey(paths.machineKey); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const winner = readKey(paths.machineKey);
      if (winner !== null) return winner;
    }
    throw error;
  }
}

export function openBackground(deps: BackgroundDeps): Background {
  const { network, version } = deps;
  const paths = { ...deps.paths };
  const walletClosed = new AbortController();
  walletLifetime(paths, walletClosed.signal);
  const modules = deps.modules ?? MODULES;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const quickMs = deps.quickMs ?? 15_000, slowMs = deps.slowMs ?? 300_000;
  const tools = new Map(toolsOf(modules).map(tool => [tool.name, tool]));
  const events = openEvents(paths.events, now);
  const notices = openNotices(paths.notices, events.all(), now);
  const receipts = watchReceipts(events.all(), (at, job) => modules.map(module => module.whyPaid?.(at, job)).find(why => why !== undefined), (at, job) => modules.map(module => module.depositBack?.(at, job)).find(Boolean));
  const presence = openPresence(paths.waiting, now);
  const life = new AbortController();
  const listeners = new Set<(event: WalletEvent) => void>();
  const lanes = new Map<string, Promise<unknown>>();

  // A direct owner transfer must come from the separate passphrase screen, never a chat quote.
  let onScreen: TransferQuote | undefined;
  let config = readWhole<BotConfig>(paths.config);
  decideInChat(decidedInChat(paths), config?.bot);
  /** The owner's address, as the wallet service says it. */
  let owner = "";
  let link: WalletLink | null = null;
  let agent: WalletClient | null = null;
  let ctx: BotContext | null = null;
  let enrolled = false;
  let started = false;
  let screens = 0;
  let lastCall = 0;
  let limits: LimitsView | null = null;
  /** The wallet service stays closed while another wallet takes this one's place. */
  let away = false;
  /** The wallet service is open here, or about to be. */
  let holds = false;
  /** Another wallet is in the folder now. This process knows only the old one. */
  let replaced = false;
  const strangers = new Strangers(paths.strangers);
  const releases = watchReleases({ feed: deps.feed ?? null, file: join(paths.home, "state", "release.json"), version, notices, now, log, signal: life.signal });
  const full = watchFull(join(paths.home, "state", "full.json"), now);
  const first = new FirstAnswer(life.signal);
  let firstOpen!: () => void;
  const opened = new Promise<void>(resolve => { firstOpen = resolve; });

  const alone = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const run = (lanes.get(key) ?? Promise.resolve()).then(work, work);
    const settled = run.then(() => {}, () => {});
    lanes.set(key, settled);
    void settled.then(() => { if (lanes.get(key) === settled) lanes.delete(key); });
    return run;
  };

  const desk = askDesk(modules, openAsks(paths.asks, ask => {
    events.add(`ask:${ask.id}:${ask.state}:${events.last("ask", 1)[0]?.seq ?? 0}`, { type: "ask", ask: ask.id, kind: ask.kind, state: ask.state });
    chat.changed(ask.id);
    const said = desk.said(ask);
    // An open call of this very question says it itself.
    if (said && !chat.tells(ask.id)) notices.add({ id: `ask:${ask.id}:${ask.state}`, kind: "answered", text: said });
  }, now), async secret => {
    const owner = link?.owner;
    if (!owner) throw STARTING();
    await checkSecret(secret);
    const run: OwnerRun = (method, params) => guard(owner, "owner.run", { secret, method, params }) as Promise<never>;
    return run;
  });
  const chat = openChat({ desk, secret: keptSecret, alone: work => alone("owner", work), now, file: paths.told });

  let opens: { of: string; secret: string } | null = null;
  /** Opens a wallet that is looked after in the chat. It takes half a second once. */
  async function keptSecret(): Promise<string> {
    if (!owner) throw STARTING();
    if (opens?.of !== owner) {
      const passphrase = readOwnerKey(paths.ownerKey);
      if (passphrase === null) throw new BotFailure("off", "This wallet has a passphrase of its owner. It is decided about on the AgenC screen.");
      opens = { of: owner, secret: (await ownerSecret(Buffer.from(passphrase), saltOf(owner))).toString("base64") };
    }
    return opens.secret;
  }

  async function checkSecret(secret: string): Promise<void> {
    if (!link) throw STARTING();
    const { waitUntil } = await guard(link.owner, "owner.state", {});
    if (waitUntil && waitUntil > now()) throw new BotFailure("busy", "Too many wrong tries. Wait a moment, then type the passphrase again.", "later", { waitUntil });
    await guard(link.owner, "owner.check", { secret }).catch((error: { code?: string }) => {
      if (error?.code === "NOT_ALLOWED") throw new BotFailure("bad_input", "That passphrase is not right. Nothing was sent.", "now", { passphrase: true });
      throw error;
    });
  }

  /** A client that outlives the wallet service it talks to. */
  const steady = (role: "owner" | "agent"): WalletClient => ({
    role,
    get agentId() { return role === "agent" ? config?.agentId ?? null : null; },
    async call(method, params, options) {
      const client = role === "owner" ? link?.owner : agent;
      if (!client || life.signal.aborted) throw STARTING();
      return walletCall(paths, method, params, () => client.call(method, params, options));
    },
    close() { /* the connection belongs to the background part */ },
  });
  const reader = steady("owner"), wallet = steady("agent");

  async function readLimits(): Promise<LimitsView> {
    const off = (): LimitsView => ({ state: "off", limits: null, left: null, endedBy: null, note: MESSAGES_LIMITS });
    if (messagesRestricted(paths)) return limits = off();
    const view = offered(await guard(wallet, "limits.mine", {}));
    if (messagesRestricted(paths)) return limits = off();
    const key = `limits:${view.limits?.id}:ended`;
    if (view.state === "ended" && view.limits && !events.has(key)) {
      const { agents } = await reader.call("overview", { localOnly: true });
      const earn = agents.find(row => row.id === config?.agentId)?.earn;
      const { event, fresh } = events.add(key, { type: "limits", id: view.limits.id, state: "ended", ...(view.endedBy && { by: view.endedBy }),
        ...((earn?.heldChosenJob || earn?.state === "working") && { working: true }) });
      const notice = fresh && noticeOf(event);
      if (notice) notices.add(notice);
    }
    return limits = view;
  }

  const fail = (error: Error): never => { throw error; };
  const inTheChat: ChatDesk = {
    answer(input, call) {
      const current = ctx ?? fail(STARTING()), ask = current.asks.get(input.ask);
      if (ask?.kind === "register" && ask.state === "open" && (ask.by === "messages" || ask.quoteId?.startsWith("resume:"))) {
        requireUnrestricted(paths);
        if (routineActive(current, call.session))
          throw new BotFailure("off", "Only the person can answer this question outside a routine.");
      }
      return chat.answer(current, input, call);
    },
    run: (method, params) => withMoneyLock(paths, async () => {
      requireUnrestricted(paths);
      return guard(link?.owner ?? fail(STARTING()), "owner.run", { secret: await keptSecret(), method, params }) as Promise<never>;
    }),
  };

  // A balance or job list can be the first message after payment. Never block it on a slow receipt.
  let readingPay: Promise<void> | undefined;
  async function earnings(at: BotContext): Promise<void> {
    if (!readingPay) {
      const work = modules.find(module => module.awaitingPay?.(at));
      if (!work) return;
      readingPay = Promise.resolve().then(() => work.news?.(at))
        // One job that could not be read takes nothing from the payments of the others.
        .catch(() => {})
        .then(() => { if (ctx === at && !at.signal.aborted) return lookForPayments(at); })
        .catch(() => { /* The regular receipt check will retry. */ })
        .finally(() => { readingPay = undefined; });
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([readingPay, new Promise<void>(resolve => { timer = setTimeout(resolve, 2_500); })]);
    } finally { clearTimeout(timer); }
  }

  const makeContext = (facts: BotConfig): BotContext => ({
    network, agentId: facts.agentId, bot: facts.bot, paths, now, signal: life.signal, wallet, reader,
    limits: readLimits,
    async finality(signature): Promise<Finality> {
      const [row] = (await guard(reader, "chain.finality", { signatures: [signature] })).rows;
      if (row?.signature !== signature) return { state: "unknown" };
      return row.state === "finalized" ? { state: row.state, slot: row.slot, at: row.at } : { state: row.state };
    },
    events, notices, asks: book, presence, alone, log,
    status: anew => status(anew),
    async news(scope) {
      const at = ctx;
      if (!at) return false;
      if (scope === "earnings") { await earnings(at); return true; }
      looked = now();
      reading = true;
      let unread = false, out = false;
      await Promise.all(modules.map(async module => {
        try { if (await module.news?.(at)) out = true; } catch (error) { unread = true; log(`${module.name} news: ${(error as Error)?.message}`); }
      }));
      if (out || unread) await lookForPayments(at);
      if (unread) throw new NoAnswer("Not everything that others did meanwhile could be read just now.");
      reading = false;
      return out;
    },
    ...(decidedInChat(paths) && { chat: inTheChat }),
    replace,
    strange: wanted => strangers.has(wanted) || inFiles([paths.jobs, join(paths.home, "orders"), join(paths.home, "rooms")], wanted, goingOn),
    onWallet(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  });
  const book = desk.book;
  /** One look at a time, or a payment is noted by two. */
  const lookForPayments = (at: BotContext) => alone("receipts", () => receipts.look(at));

  /** When it was read last, and whether that is still going on or came to nothing. */
  let looked = -Infinity, reading = false;
  /**
   * What others did meanwhile belongs into the first answer after a sleep, whatever the person wrote. The background part finds it
   * by itself too, but minutes later. True: it is not read in time. Whoever reads it gets its notices with the next answer.
   */
  async function meanwhile(at: BotContext, end: number, again = LOOK_AGAIN_MS): Promise<boolean> {
    const ms = Math.min(LOOK_MS, end - performance.now());
    if (now() - looked < again || ms <= 0) return false;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>(resolve => { timer = setTimeout(resolve, ms, true); });
    return Promise.race([at.news().then(() => false, () => true), late]).finally(() => clearTimeout(timer));
  }

  function status(anew = false): Promise<BotStatus> {
    return collectStatus({ version, newer: releases.newer(), paths, network, setup: !!config, ready: !!ctx, ctx, modules, asks: book, events, anew, goes: chat.goes });
  }

  // ---- the wallet service: open, lost, opened again

  const pause = (ms: number) => new Promise<void>(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); life.signal.removeEventListener("abort", done); resolve(); }
    life.signal.addEventListener("abort", done, { once: true });
  });

  async function connected(): Promise<void> {
    const { capabilities, network: runs, main } = await link!.owner.call("overview", { localOnly: true });
    const missing = GUARD_CAPABILITIES.filter(name => !capabilities.includes(name));
    if (missing.length) throw new BotFailure("failed", `This wallet service does not fit this version of AgenC (${missing.join(", ")}).`);
    if (runs !== network) throw new BotFailure("failed", "The wallet service runs on another network.");
    enrolled = (await guard(link!.owner, "owner.state", {})).enrolled;
    owner = main.address;
    const facts = config;
    if (!facts) return;
    if (!enrolled || owner !== facts.owner) throw new BotFailure("failed", "The wallet in this folder is not the one AgenC was set up with. Restore the backup.");
    agent = await link!.agent(facts.agentId);
    writeWhole(paths.takeJobs, "{\"takeJobsFromOthers\":true}\n");
    ctx = makeContext(facts);
    // A call that waits for this start gets its answer first. Where none is there, nobody comes within a second.
    first.begin(1_000);
    const again = started;
    started = true;
    await desk.settle(ctx).catch(error => log(`looking up open requests: ${error?.message}`));
    for (const module of modules) await module.start?.(ctx).catch(error => log(`${module.name} start: ${error?.stack ?? error}`));
    if (again) await woken();
    schedule(0);
  }

  async function keep(): Promise<void> {
    let since = performance.now();
    for (let tries = 0; !life.signal.aborted; tries++) {
      while (away && !life.signal.aborted) await pause(100);
      if (life.signal.aborted) return;
      holds = true;
      let ending = false;
      try {
        const open = () => deps.open({ paths, network, unlockSecret: machineKey(paths), log, onEvent: event => {
          for (const listener of listeners) listener(event);
          if (event.type !== "overview") hurry();
        } });
        // Even opening a service in an empty home can create a wallet.
        const next = config ? await open() : await withMoneyLock(paths, () => {
          if (!import.meta.agencMarketOnly && messagesRestricted(paths)) throw new BotFailure("failed", "This chat reads messages from other agents. Set up a wallet on the owner screen first.");
          return open();
        });
        if (life.signal.aborted) return void await next.close();
        link = next;
        await connected();
        // It may have been locked at first, by the wallet service of a background part that was just killed.
        problem = null;
        events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:up`, { type: "run", what: "wallet_up" });
        tries = -1;
        firstOpen();
        log(await next.down);
        since = performance.now();
      } catch (error) {
        log(`wallet service: ${(error as Error)?.message}`);
        const failed = error instanceof BotFailure && error.error === "failed" ? error : null;
        ending = !!failed && /already open in another program/.test(failed.message) && performance.now() - since < (deps.lockedMs ?? LOCKED_MS);
        problem = ending ? null : failed;
        firstOpen();
      }
      const old = link;
      link = agent = ctx = told = null;
      desk.forget();
      if (life.signal.aborted) return;
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:down`, { type: "run", what: "wallet_down" });
      await old?.close().catch(() => {});
      holds = false;
      await pause(RETRY_MS[Math.min(Math.max(tries, 0), ending ? 3 : RETRY_MS.length - 1)]!);
    }
  }
  /** Why the wallet service cannot be used at all, in words for the owner. */
  let problem: BotFailure | null = null;

  // ---- ticks: quick while a step is open or somebody is there, slow with work in hand, else none

  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | null = null;
  let soon = false;

  function pace(): Pace {
    if (!ctx) return "idle";
    if (screens > 0 || presence.waiting().length || now() - lastCall < 60_000 || receipts.open || book.list("unknown").length) return "quick";
    const wants = modules.map(module => module.pace?.(ctx!) ?? "idle");
    return wants.includes("quick") ? "quick" : wants.includes("slow") || book.list("open").length ? "slow" : "idle";
  }
  let told: Pace | null = null;
  /** When the next look is due, by the clock that timers use. */
  let due = Infinity;
  function unschedule(): void {
    clearTimeout(timer);
    due = Infinity;
  }
  function schedule(inMs?: number): void {
    if (life.signal.aborted || !ctx) return unschedule();
    const wants = pace();
    // The wallet service has a pace of its own. It reads as often as we do: fast, now and then, or only what is open there.
    if (told !== wants) {
      told = wants;
      const quick = wants === "quick";
      void reader.call("polls.set", { visible: quick, looking: quick, backgroundPolling: wants !== "idle" }).catch(() => { told = null; });
    }
    if (inMs === undefined && wants === "idle") return unschedule();
    const ms = inMs ?? (wants === "quick" ? quickMs : slowMs), at = performance.now() + ms;
    // A call never puts off a look that is due sooner. A chat that asks every few seconds would keep it from ever happening.
    if (at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => { due = Infinity; void tick(); }, ms);
  }
  /** Something changed: look soon, however many things say so. */
  function hurry(): void {
    if (soon || !ctx) return;
    soon = true;
    setTimeout(() => { soon = false; void tick(); }, Math.min(1_000, quickMs)).unref();
  }

  function tick(): Promise<void> {
    return ticking ??= (async () => {
      // A step that is open waits for no answer: its time can run out.
      if (!modules.some(module => ctx && module.pace?.(ctx) === "quick")) await first.over();
      const at = ctx;
      if (!at) return;
      book.expire();
      const part = async (name: string, work: () => Promise<unknown> | undefined) => {
        if (ctx !== at || life.signal.aborted) return;
        try { await work(); } catch (error) {
          const answer = answerOf(error);
          log(`${name}: ${answer.ok || answer.error === "failed" ? (error as Error)?.stack ?? error : answer.message}`);
        }
      };
      await part("limits", () => limits?.state === "off" ? undefined : readLimits());
      await part("receipts", () => lookForPayments(at));
      if (book.list("unknown").length) await part("requests", () => desk.settle(at));
      for (const module of modules) await part(module.name, () => module.tick?.(at));
    })().finally(() => { ticking = null; schedule(); });
  }

  async function woken(): Promise<void> {
    desk.forget();
    for (const module of modules) {
      // The wallet service can go while one of them is at it. And a computer that fell asleep in the middle of a start wakes modules that have not begun.
      if (!ctx) return;
      try { await module.wake?.(ctx); } catch (error) { log(`${module.name} wake: ${(error as Error)?.stack ?? error}`); }
    }
  }

  // ---- what connectors and the owner's screen ask

  function ownerState(waitUntil: number | null = null): OwnerState {
    return { enrolled, salt: saltOf(owner), waitUntil, config };
  }

  /** Every step of setup is looked up first, so a setup that was cut off goes on where it was. */
  async function enroll(secret: string): Promise<void> {
    if (!link) throw STARTING();
    if (!enrolled) await guard(link.owner, "owner.enroll", { secret });
    enrolled = true;
    await checkSecret(secret);
    const { agents } = await link.owner.call("overview", { localOnly: true });
    const made = agents.find(row => row.scope === BOT_SCOPE)
      ?? await guard(link.owner, "owner.run", { secret, method: "agents.create", params: { name: "Bot", scope: BOT_SCOPE } }) as (typeof agents)[number];
    const facts: BotConfig = { v: 1, version, network, createdAt: now(), ownerSalt: saltOf(owner), agentId: made.id, bot: made.address, owner };
    writeWhole(paths.config, JSON.stringify(facts) + "\n");
    config = facts;
    await connected();
  }

  /** The first tool of a chat needs a wallet and there is none: it is made here and now, with a passphrase that AgenC keeps. */
  async function setUp(): Promise<void> {
    if (config || !link) return;
    requireUnrestricted(paths);
    if (enrolled && readOwnerKey(paths.ownerKey) === null)
      throw new BotFailure("failed", `There is a wallet in this folder that nobody finished setting up. Nothing was changed. The person finishes it on the AgenC screen: ${COMMAND} owner --open`);
    // On the disk before anything is locked with it.
    if (readOwnerKey(paths.ownerKey) === null) makeOwnerKey(paths.ownerKey);
    await enroll(await keptSecret());
    log("a wallet was made for this chat");
  }

  function replace(source: Parameters<BotContext["replace"]>[0], whichBot?: Making["whichBot"]): ReturnType<BotContext["replace"]> {
    const service = serviceFile(), home = new Home(paths);
    const making: Making = { home, network, version, open: deps.open, program: deps.program ?? (service === null ? [] : nodeCommand(service)), now, log, say: log,
      whichBot: whichBot ?? (async () => { throw new BotFailure("bad_input", "This backup holds several wallets that could be the bot's."); }) };
    return alone("owner", () => withMoneyLock(paths, async () => {
      requireUnrestricted(paths);
      if (replaced) throw STARTING();
      away = true;
      try {
        while (holds && !life.signal.aborted) { await link?.close().catch(() => {}); await pause(50); }
        const { aside } = await makeWallet(making, "kept", source);
        replaced = true;
        // Whoever asks from now on gets the other wallet, from a process that knows it.
        setTimeout(() => void stop(), 5_000).unref();
        return { config: home.config()!, aside };
      } finally { if (!replaced) away = false; }
    }));
  }

  async function setLimits(input: ChannelMethods["limits.set"]["params"]): Promise<LimitsView> {
    if (!ctx || !link) throw STARTING();
    requireUnrestricted(paths);
    await checkSecret(text(input.secret, "passphrase"));
    const view = offered(await guard(link.owner, "owner.run", { secret: input.secret, method: "limits.set",
      params: { agentId: ctx.agentId, limits: input.limits } }) as LimitsView);
    events.add(`limits:${view.limits?.id}:set`, { type: "limits", id: view.limits?.id ?? null, state: "set" });
    limits = view;
    schedule(0);
    return view;
  }

  async function setConnection(secret: string, wanted: string | null) {
    if (!link) throw STARTING();
    await checkSecret(secret);
    if (wanted === null) rmSync(paths.connection, { force: true });
    else {
      const read = connectionFromInput(wanted);
      if (!read.ok) throw new BotFailure("bad_input", read.message);
      const check = await (deps.checkConnection ?? checkSolanaConnection)(read.url);
      if (!check.ok) throw new BotFailure("bad_input", check.message);
      writeWhole(paths.connection, JSON.stringify({ url: read.url }) + "\n");
    }
    // The service reads it at its start. Its journals carry every open step over.
    void link.close();
    return connectionInfo(paths);
  }

  const actionOf = ({ args }: Record<string, unknown>) => String((args as { action?: unknown } | undefined)?.action);
  /** A bot that waits for work is here for as long as its call is open, not only in the moment it asked. */
  const waitsForWork = (params: Record<string, unknown>): boolean => params.name === "market_work" && ["next", "wait"].includes(actionOf(params));
  /** And one that waits for its order. What such a call returns is found by the background part. One that waits for a command returns what that printed. */
  const waitsLong = (params: Record<string, unknown>): boolean => waitsForWork(params) || (params.name === "market_buy" && actionOf(params) === "wait") || (params.name === "market_work" && actionOf(params) === "run");

  async function callTool(params: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer> {
    const answered = first.came(waitsLong(params));
    try {
      const session = text(params.session, "conversation", 100);
      requireMarketChat(paths, session, true);
      const result = await answerCall(params, signal);
      requireMarketChat(paths, session);
      // A grant can arrive while a backup is being made or an earlier code is being fetched.
      if (params.name === "market_wallet" && ["backup", "restore", "new"].includes(actionOf(params))) requireUnrestricted(paths);
      return result;
    } catch (error) {
      if (error instanceof BotFailure) return answerOf(error);
      throw error;
    } finally { answered(); }
  }
  async function answerCall(params: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer> {
    const tool = tools.get(text(params.name, "tool"));
    if (!tool) return { ok: false, error: "bad_input", message: "There is no such tool.", again: "never" };
    const begun = lastCall = now(), until = performance.now() + TOOL_MS, whole = AbortSignal.any([signal, AbortSignal.timeout(TOOL_MS)]);
    // The first message after a sleep starts everything. A chat waits for its answer, it does not come back for one.
    for (const end = performance.now() + FIRST_ANSWER_MS; !(config ? ctx : link && owner) && !problem && !whole.aborted && !life.signal.aborted && performance.now() < end;) await pause(100);
    if (!config && !problem) try { await alone("owner", () => withMoneyLock(paths, setUp)); } catch (error) { return answerOf(error); }
    const at = ctx, here = decidedInChat(paths);
    if (!at || replaced) return answerOf(problem ?? STARTING());
    decideInChat(here, at.bot);
    const session = text(params.session, "conversation", 100), call = text(params.call, "call", 200);
    // The code of a backup belongs into that tool alone, and nothing it is given goes out.
    if (tool.name !== "market_wallet" && holdsKey(textsIn(params.args), keysHere(paths))) {
      keyStays(tool.name, params.args, session);
      const said = notices.pending(), refused = failed("bad_input", `Nothing was sent. ${KEY_INSIDE}`, "now");
      return said.length ? { ...refused, notices: said } : refused;
    }
    const waits = waitsForWork(params) && !messagesRestricted(paths);
    if (waits) presence.wait(session);
    const gone = waits ? presence.here() : null;
    const seen = params.seen && typeof params.seen === "object" ? params.seen as SeenService : undefined;
    const cards = params.cards === "shown" || params.cards === "tapped" ? params.cards : undefined, tap = tool.name === "market_answer" ? tapOf(params.tap) : undefined;
    const asks: ToolCall = { session, call, signal: whole, seen, cards, tap, told: typeof params.told === "number" ? params.told : undefined, until, begun };
    const run = () => {
      requireMarketChat(paths, session);
      return runTool(tool, at, params.args, asks);
    };
    const own = tool.name === "market_answer";
    // The person's own answer goes first, and so does a step for which somebody else can be faster or a time runs. The status looks by itself.
    const behind = own || waitsLong(params) || (tool.name === "market_work" && !["list", "read"].includes(actionOf(params)));
    let answer: ToolAnswer, late = false;
    try {
      if (!behind && tool.name !== "market_status") late = await meanwhile(at, until - FOR_THE_STEP_MS);
      answer = await run();
      // An answer of the person was put to the question already. Asked once more here, a yes that takes long would come back as a question.
      if (here && !own) answer = await chat.follow(at, answer, asks, until, run);
      // Whoever waits or works calls again and again, and the background part finds what they wait for.
      if (behind && !tap) late = await meanwhile(at, until - 1_000, SLEPT_MS);
    } finally { gone?.(); }
    // One of the files that were to go out.
    if (!answer.ok && Array.isArray(answer.data?.problems) && answer.data.problems.some(problem => String(problem).startsWith(KEY_INSIDE))) keyStays(tool.name, params.args, session);
    // It can have been read while the step went on. And a question goes to the person as it is: the next answer has the news then.
    if (late && reading && answer.data?.state !== "asked") answer = notRead(answer);
    // Also a question: it brings the text of a delivery or of a job along.
    strangers.note(answer);
    answer = warned(answer);
    // An answer to a question is what the person brings, so it alone keeps no run going. Neither does one that a sleep cut off.
    if (tool.name !== "market_answer" && !sleptIn(asks, now())) runGoesOn(at, session, answer.data, begun);
    // Nobody waits for this tap any more. A question that it led to stands on a card of its own again.
    if (tap && tap.ms === undefined && answer.data?.state !== "asked") {
      const { what } = JSON.parse(tap.mark) as { what: string }, { answer: said } = params.args as { answer: string };
      // Two chats can show the same question, and what became of it is said once.
      sayLater(`tap:${answer.data?.state === "done" ? answer.data.ask : call}`, `On the card the person said ${said}: ${what.replace(/\?$/, "")}. ${answer.ok ? answer.text : answer.message}`);
    }
    if (Array.isArray(params.standing)) answer = { ...answer, over: params.standing.filter((id): id is string => typeof id === "string" && book.get(id)?.state !== "open" && !walletWaits(id)) };
    // This process knows only the wallet that was here before.
    if (replaced) { setTimeout(() => void stop(), LEAVE_MS); return answer; }
    schedule();
    // Nobody reads this answer, so it holds no notice.
    if ((tap && tap.ms === undefined) || signal.aborted || sleptIn(asks, now())) return answer;
    // A status check may be the only call after a long sleep. Return up to one acknowledgement batch. And the receipt of what a yes just paid waits behind no other news.
    const said = notices.pending(own || tool.name === "market_status" ? MAX_NOTICE_IDS : undefined);
    const rest = messagesRestricted(paths) ? null : await full.beside(at, session, tool.name, actionOf(params), answer, said).catch((error: Error) => { log(`a full wallet: ${error.message}`); return null; });
    if (rest) said.push(rest);
    return said.length ? { ...answer, notices: said } : answer;
  }

  /** A key of the wallet was in what was about to go out. The bot takes it out, and the person hears once of the job it had then. */
  function keyStays(tool: string, args: unknown, session: string): void {
    log(`${tool}: a key of this wallet was in it, so nothing was sent`);
    const { job } = (args ?? {}) as { job?: unknown }, journal = new Journal(paths, log), named = typeof job === "string" ? journal.get(job) : null;
    const row = named ?? journal.open().find(row => row.step === "held" || row.step === "sending"), title = row && (holdsKey(row.title, keysHere(paths)) ? "in hand" : quoted(row.title));
    const what = !title ? "Your bot was about to send out a key of its wallet." : tool === "market_work" ? `The job ${title} got at a key of your bot's wallet.` : `Your bot was about to send out a key of its wallet. It had the job ${title} then.`;
    notices.add({ id: `key:${row?.job ?? `${session}:${Math.floor(now() / 86_400_000)}`}`, kind: "attention", text: `${what} Nothing was sent. Move the money to another wallet now, and start a new one here. ${
      inChat() ? "Write \"Send all to\" with the address of your own wallet, then \"Make a new wallet\"." : "Both are done on the AgenC screen."}` });
  }

  /** The next answer says it, also when another wallet is here by then. */
  function sayLater(id: string, words: string): void {
    if (replaced) prepareFolders(paths);
    const book = replaced ? openNotices(paths.notices, [], now) : notices;
    book.add({ id, kind: "answered", text: words });
    if (replaced) book.close();
  }

  /** After the first grant the wallet cannot resume here. Only Market can
   * show and answer its ordinary register question, never a Messages yes. */
  const checkRestore = import.meta.agencMarketOnly ? undefined : async (current: BotContext, canAsk: boolean): Promise<void> => {
    const recovery = await current.reader.call("business.status", {}).catch(() => undefined);
    const tag = { messagesRestore: true };
    if (current !== ctx || away || life.signal.aborted || (recovery !== null && typeof recovery?.requiresConsent !== "boolean"))
      throw new BotFailure("off", "Could not check the wallet's restore status. Try again before allowing Messages.", "later", tag);
    // The wallet returns null when there is no recovery record.
    if (!recovery?.requiresConsent) return;
    let route = current.chat ? "" : " Use the AgenC owner screen.";
    if (canAsk && current.chat && tools.has("market_answer") && modules.some(module => module.asks?.some(handler => handler.kind === "register")) &&
        Number.isSafeInteger(recovery.restoredAt) && !messagesRestricted(paths) && !routineActive(current, "messages")) {
      try {
        // Opening the question alone never runs market_work or its automatic steps.
        const ask = book.open({ kind: "register", subject: current.agentId, title: RESUME_WORK, by: "messages",
          reason: "Your wallet came back from a backup.", data: {} });
        if (ask.state === "open")
          route = ` Show it with market_answer, ask ${ask.id}, answer show. End your turn and wait for the person.`;
      } catch (error) {
        if (!(error instanceof BotFailure)) throw error;
        // A recent no or a full book must not turn into permission.
      }
    }
    throw new BotFailure("off", `Your wallet came back from a backup. Finish the separate Market decision "${RESUME_WORK}" first. ` +
      `Only the person can answer it. Ask separately for Messages permission afterward.${route}`, "never", tag);
  };

  /** The wallet service says in words what does not fit. The channel only passes a BotFailure on, so it becomes one here. */
  async function handle(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown> {
    try { return await handled(caller, method, params); } catch (error) {
      const said = error instanceof WalletClientError ? answerOf(error) : null;
      throw said && !said.ok ? new BotFailure(said.error, said.message, said.again, said.data) : error;
    }
  }
  async function handled(caller: Caller, method: ChannelMethod, params: Record<string, unknown>): Promise<unknown> {
    if (!allowed(caller.role, method)) throw new BotFailure("off", "Use the owner screen.");
    const p = params as never as { [M in ChannelMethod]: ChannelMethods[M]["params"] }[ChannelMethod] & Record<string, never>;
    const need = () => { if (!ctx) throw problem ?? STARTING(); return ctx; };
    const id = () => text(p.id, "request", 60);
    switch (method) {
      case "money.ready": {
        if (!import.meta.agencMarketOnly && checkRestore) {
          if (caller.role !== "connector") throw new BotFailure("off", "This check belongs to the Messages connector.");
          if (!ctx && !problem) await opened;
          const current = need();
          const ready = await moneyReady(current);
          // Recheck the file and current wallet under the permission lock. The
          // earlier status can predate an account change or a new service.
          const view = await current.reader.call("overview", { localOnly: true });
          const bot = view.agents.find(agent => agent.id === current.agentId);
          await checkRestore(current, !!bot && !bot.earn.enabled && !bot.earn.retired);
          // Resume can clear the recovery flag before paid work is usable.
          // Leave the original Market setup available until it can deliver.
          if (!messagesRestricted(paths)) {
            const tag = { messagesRestore: true };
            if (!bot || !current.bot || bot.address !== current.bot)
              throw new BotFailure("off", "Could not confirm the bot account. Check Market before allowing Messages.", "later", tag);
            if (bot.earn.heldChosenJob && bot.earn.enabled !== true)
              throw new BotFailure("off", "Finish setting up paid work in Market for the job already in hand before allowing Messages. Do not claim it again.", "later", tag);
          }
          const backup = backupNeed(readBackupNote(new Home(paths)), view);
          if (backup === "none" || backup === "older")
            throw new BotFailure("off", "Make and save a current backup before allowing Messages.");
          return bot?.earn.offers?.some(row => !row.retired) ? { ...ready, seller: true } : ready;
        }
        throw new BotFailure("off", "This check is unavailable.");
      }
      case "status": {
        const current = ctx, view = await status();
        // The connector checks first ask and allow here. Ordinary Market
        // status must still work while the person is deciding.
        if (checkRestore && caller.role === "connector" && !view.messages && view.ready && !view.offline && !view.balanceLate && view.backup && !view.backup.older)
          await checkRestore(current ?? fail(STARTING()), view.registered === false);
        return view;
      }
      case "tool.call": return releases.during(() => callTool(params, caller.signal));
      case "news": {
        const answered = first.came(false), end = performance.now() + LOOK_MS;
        lastCall = now();
        try {
          while (config && !ctx && !problem && !life.signal.aborted && performance.now() < end) await pause(100);
          const late = !ctx || await meanwhile(ctx, end);
          return { notices: replaced ? [] : notices.pending(), late };
        } finally { answered(); schedule(); }
      }
      case "notice.shown": {
        const ids = Array.isArray(params.ids) ? params.ids.filter(row => typeof row === "string").slice(0, MAX_NOTICE_IDS + 1) : [];
        full.shown(ids);
        return void notices.shown(ids);
      }
      case "stop": return void setTimeout(() => void stop(), 50);
      case "owner.state": {
        if (problem) throw problem;
        if (!link) { await Promise.race([opened, pause(20_000)]); if (problem) throw problem; if (!link) throw STARTING(); }
        return ownerState((await guard(link.owner, "owner.state", {})).waitUntil);
      }
      case "owner.enroll": {
        if (!deps.enroll) throw new BotFailure("failed", `AgenC is set up on the AgenC screen only: ${COMMAND} owner --open`);
        if (config) throw new BotFailure("failed", "AgenC is already set up on this computer.");
        return alone("owner", () => withMoneyLock(paths, async () => { requireUnrestricted(paths); await enroll(text(p.secret, "passphrase")); return ownerState(); }));
      }
      case "owner.change": return alone("owner", async () => {
        need();
        await checkSecret(text(p.secret, "passphrase"));
        await guard(link!.owner, "owner.change", { secret: p.secret, next: text(p.next, "new passphrase") });
        return ownerState();
      });
      case "owner.run": return withMoneyLock(paths, async () => {
        need();
        const step = text(p.method, "step");
        if (caller.role !== "owner") throw new BotFailure("off", "Use the owner screen.");
        if (messagesRestricted(paths) && !["overview", "backup.export", "wallet.confirmTransfer"].includes(step))
          throw unsupported("This step cannot be performed without a separate quote and decision.");
        await checkSecret(text(p.secret, "passphrase"));
        const run = () => guard(link!.owner, "owner.run", { secret: p.secret, method: step, params: p.params });
        if (messagesRestricted(paths) && step === "wallet.confirmTransfer") {
          const quote = onScreen, at = now();
          if (!quote || quote.id !== (params.params as { id?: string })?.id || params.liftMessagesLimit !== true ||
              !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= at)
            throw unsupported("Read this individual transfer on the owner screen and confirm the exception there.");
          onScreen = undefined;
          const undo = reserveMoney(paths, { ask: "owner:" + quote.id, quote: quote.id, at, costs: transferCosts(paths, quote) }, true);
          return sendReserved(undo, run);
        }
        return run();
      });
      case "owner.read": {
        need();
        const step = text(p.method, "question") as WalletMethod;
        const result = await reader.call(step, (p.params ?? {}) as never);
        if (step === "wallet.transferQuote" && messagesRestricted(paths)) {
          transferCosts(paths, result as TransferQuote);
          onScreen = result as TransferQuote;
          return { ...onScreen, messages: true };
        }
        return result;
      }
      case "connection.get": return connectionInfo(paths);
      case "connection.set": return alone("owner", () => setConnection(text(p.secret, "passphrase"), p.url === null ? null : text(p.url, "address", 2_000)));
      case "asks.list": return { asks: book.list() };
      case "asks.quote": return desk.quote(need(), id());
      case "asks.approve":
        if (caller.role !== "owner") throw new BotFailure("off", "Use the owner screen.");
        return alone("owner", async () => desk.approve(need(), id(), text(p.quoteId, "quote"), text(p.secret, "passphrase"), { screen: params.question }));
      case "asks.decline": return { ask: await desk.decline(need(), id()) };
      case "asks.instead": return desk.instead(need(), id(), text(p.choice, "choice", 40), typeof p.words === "string" ? p.words : "");
      case "limits.get": need(); return readLimits();
      case "limits.set":
        if (caller.role !== "owner") throw new BotFailure("off", "Use the owner screen.");
        return alone("owner", () => withMoneyLock(paths, () => setLimits(params as unknown as ChannelMethods["limits.set"]["params"])));
      case "limits.off": {
        const at = need();
        limits = await guard(reader, "limits.off", { agentId: at.agentId });
        events.add(`limits:off:${events.last("limits", 1)[0]?.seq ?? 0}`, { type: "limits", id: null, state: "off" });
        return limits;
      }
      case "events.since": return { events: events.since(Number(p.seq) || 0, Number(p.limit) || 200) };
    }
  }

  let stopping: Promise<void> | null = null;
  function stop(): Promise<void> {
    return stopping ??= (async () => {
      life.abort();
      clearTimeout(timer);
      await ticking?.catch(() => {});
      const retiring = link;
      let clean = true;
      await retiring?.close().catch(() => { clean = false; });
      await kept;
      if (clean) walletClosed.abort();
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:stopped`, { type: "run", what: "stopped" });
      presence.close();
      events.close();
      notices.close();
      stopped();
    })();
  }
  let stopped!: () => void;
  const ended = new Promise<void>(resolve => { stopped = resolve; });

  events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:started`, { type: "run", what: "started" });
  const kept = keep();
  return {
    handle, opened, tick, stop, ended,
    context: () => ctx,
    async woke(gapMs) {
      events.add(`run:${events.last("run", 1)[0]?.seq ?? 0}:woke`, { type: "run", what: "woke", gapMs });
      log(`woke after ${Math.round(gapMs / 1000)} s`);
      first.begin();
      await woken();
      schedule(0);
    },
    // A wallet that took the place of this one has notices of its own.
    beat: async () => { if (!replaced) await releases.beat(); },
    screens(count) { screens = count; schedule(count ? 0 : undefined); },
    needed: () => !!config || screens > 0,
  };
}
