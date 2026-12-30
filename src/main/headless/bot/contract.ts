/**
 * The types every part of the headless Market shares. How it all fits together is in docs/bot/design.md.
 * Types and fixed words only: no file, socket or wallet is touched from here.
 *
 * W in comments is the wallet service of agenc-protocol. It checks the limits and the passphrase, nothing here does.
 */
import type { z } from "zod";
import type { MethodParams, MethodResult, SeenService, WalletEvent, WalletMethod } from "../../../vendor/agenc-wallet/protocol.js";
import type { WalletClient } from "../../../vendor/agenc-wallet/socket-client.js";
import type { BackupSource, Making } from "./owner/making.js";

export const CONTRACT_VERSION = 1;

// ---------------------------------------------------------------- money

/** Base units: millionths of a USDC, or lamports. */
export interface Amount { asset: "USDC" | "SOL"; units: string }

// --------------------------------------------------------------- limits

/**
 * What a job asks for, read by the wallet service from the verified job text:
 * text: an answer in words is enough. files: named files must come with it. pull_request: needs one on GitHub.
 * contest: several work, one is paid. service: an order for one of the bot's own services.
 */
export const WORK_KINDS = ["text", "files", "pull_request", "contest", "service"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];
/** What a person can allow. A pull request needs a login, and none belongs where the code of others runs, so the bot takes no such job for now. */
export const OFFERED_KINDS = ["text", "files", "contest", "service"] as const satisfies readonly WorkKind[];

export interface WorkLimits { kinds: WorkKind[]; jobs: number; perJobCents: number; totalCents: number; minPayCents: number }
export interface BuyLimits { orders: number; perOrderCents: number; totalCents: number; payAlone: boolean }

/** What the owner lets the bot do alone. Kept and checked by the wallet service, set only with the passphrase. */
export interface BotLimits {
  /** Made by the wallet service, new on every save. All counts belong to one id. */
  id: string;
  setAt: number;
  until: number;
  /** Most network cost, with rent that stays on the network, for all steps together. */
  networkLamports: string;
  work: WorkLimits | null;
  buy: BuyLimits | null;
}
export type LimitsInput = Omit<BotLimits, "id" | "setAt">;
export type LimitsEnd = "time" | "jobs" | "risk" | "orders" | "spend" | "network";
export interface LimitsView {
  limits: BotLimits | null;
  state: "off" | "on" | "ended";
  endedBy: LimitsEnd | null;
  left: { ms: number; networkLamports: string; jobs: number; riskCents: number; orders: number; spendCents: number } | null;
  /** Why the wallet service itself switched them off, or why they allow no work any more, in words for the owner. */
  note?: string;
}
/** The longest time limits may run. */
export const MAX_LIMITS_MS = 31 * 86_400_000;

// ----------------------------------------------------------------- asks

export const ASK_KINDS = [
  "hire", "post", "pay", "changes", "turn_down", "choose", "rate", "cancel", // buy
  "claim", "deliver", "give_back", "register", "dispute", "accept_turn_down", // work
  "offer", "offer_change", "retire_service", // sell
  "top_up", "limits", // owner
  "send", "stop", "gather", "collect", // chat
] as const;
export type AskKind = (typeof ASK_KINDS)[number];
/** replaced: another request about the same thing took its place. */
export type AskState = "open" | "approved" | "declined" | "expired" | "gone" | "done" | "failed" | "unknown" | "replaced";

/** Something that waits for the owner. */
export interface Ask<D = unknown> {
  id: string;
  kind: AskKind;
  /** What it is about, in the wallet's own id (a task, a job, an offer). One open ask per kind and subject. */
  subject: string;
  /** One line for the list, at most 60 characters. */
  title: string;
  /** The bot's own words. Always shown apart from the figures, as the bot's. */
  reason: string;
  /** Which conversation asked. */
  by: string;
  openedAt: number;
  /** After this it is expired. Nothing was sent. */
  until: number;
  state: AskState;
  /** When it got this state. A no holds for a day from here. */
  decidedAt?: number;
  /** The quote shown last. */
  quoteId: string | null;
  /** What was decided on, so that the same thing is not asked again for a day after a no. */
  fingerprint: string | null;
  /** One plain sentence about how it ended. */
  outcome: string | null;
  /** What the person does next (`AskEnd.next`). Shown on the screen after the outcome, never told in the chat. */
  next?: string;
  /** The ways out its last quote offered. After a no they stand open until `until`: then it goes on by itself, such as a payment. */
  instead?: Quote["instead"];
  /** Private to the module that owns this kind. */
  data: D;
}

/** The exact figures of one decision. Made fresh when the owner opens the ask, and again right before a yes is sent. */
export interface Quote {
  /** The question included the Messages warning and exact costs. Older questions cannot authorize it. */
  messages?: true;
  question?: string;
  /** Principal already held on-chain. Only jobs.approve may release it. */
  fundedJob?: string;
  /** Only the completed job shown can receive this public review or service rating. */
  reviewJob?: string;
  /** The wallet service's own id where it has one. A yes sends exactly this. */
  quoteId: string;
  expiresAt: number;
  heading: string;
  /** `theirs`: words of somebody on the marketplace. A chat gets them as data only. `idle`: this part allows nothing, so a chat asks nothing about it. */
  lines: { label: string; value: string; theirs?: true; idle?: true }[];
  /** A brief, a delivery or what the bot is about to publish, shown in full and scrollable. */
  text?: string;
  /** Who wrote `text`. "bot": the bot did, and it becomes public with the yes. Missing: somebody else. */
  textBy?: "bot" | "other";
  /** In words, for one line: "1.00 USDC and up to 0.0021 SOL". */
  total: string;
  /** The same as numbers, for the sum over several yeses: the most that leaves the paying purse. */
  costs: Amount[];
  paidBy: "bot" | "owner" | "nobody";
  warning?: string;
  /** Digest of everything that matters for the decision, without times and exchange rates. */
  fingerprint: string;
  /** Ways out that are offered right after a no. With `question` the owner types one line first. */
  instead?: { choice: string; label: string; question?: string }[];
  /** A job somebody ordered from a service of this bot. The yes to the service named it (background/chat.ts). */
  ordered?: true;
}

export interface AskEnd {
  state: Exclude<AskState, "open">;
  outcome: string;
  /** What the person does next, such as writing to the bot. For the screen only: in the chat the bot would say it to the one who writes to it. */
  next?: string;
  ref?: string;
}
export type QuoteAnswer = Quote | { gone: string };

/**
 * Runs one owner method of the wallet service with the passphrase the owner just typed. It works during this one
 * approve() only. The background part forgets the secret when approve() returns.
 */
export type OwnerRun = <M extends WalletMethod>(method: M, params: MethodParams<M>) => Promise<MethodResult<M>>;

export interface AskHandler<D = unknown> {
  kind: AskKind;
  /** Fresh and exact. Sends nothing. */
  quote(ctx: BotContext, ask: Ask<D>): Promise<QuoteAnswer>;
  /** `quote` is the one the owner saw. Throw BotFailure("changed") when it no longer holds. */
  approve(ctx: BotContext, ask: Ask<D>, quote: Quote, run: OwnerRun): Promise<AskEnd>;
  /** The outcome is shown to the owner right after the no: what happens now, also by itself. */
  decline(ctx: BotContext, ask: Ask<D>): Promise<AskEnd>;
  /** Opens the request the owner chose after a no (`Quote.instead`) and returns it. `words`: the line the owner typed, or "". */
  instead?(ctx: BotContext, ask: Ask<D>, choice: string, words: string): Promise<Ask>;
  /** Looks up an ask whose answer was lost. Null: still not known. */
  settle?(ctx: BotContext, ask: Ask<D>): Promise<AskEnd | null>;
}

export interface AskInput<D> {
  kind: AskKind; subject: string; title: string; reason: string; by: string; data: D;
  /** When the thing itself ends (a job, a review time). Without it the ask ends after a day. */
  until?: number;
  fingerprint?: string;
  /** One subject is one question and the last wish counts: every other open ask about it ends as replaced, in the same write. */
  replaces?: boolean;
}

export interface AskBook {
  /** Opens an ask, or answers the open one for the same kind and subject. Throws BotFailure("declined") within a day after a no to the same fingerprint. */
  open<D>(input: AskInput<D>): Ask<D>;
  get(id: string): Ask | null;
  find(kind: AskKind, subject: string): Ask | null;
  /** Open ones first, the oldest first. */
  list(state?: AskState): Ask[];
  /** The step an ask was about ended without the owner: taken by somebody else, delivered, too late. */
  close(id: string, end: AskEnd): void;
}

// --------------------------------------------------------------- events

export type RunEvent = { type: "run"; what: "started" | "woke" | "wallet_up" | "wallet_down" | "stopped" | "notes_begun" | "routine_offered" | "routine_ran" | "routine_goes" | "only_awake"; gapMs?: number };
/** A step that signs something, noted before it is sent. */
export type StepEvent = { type: "step"; op: string; what: string; state: "begun" | "done" | "unknown" | "failed"; ref?: string };
export type WorkEvent = {
  type: "work"; job: string; task: string; from: "open" | "service"; reason?: string;
  state: "claimed" | "given" | "delivered" | "changes" | "turned_down" | "given_back" | "lost" | "failed";
};
export type OrderEvent = {
  type: "order"; order: string; kind: "hire" | "post"; amount?: Amount; reason?: string;
  state: "placed" | "taken" | "delivered" | "paid" | "changes" | "turned_down" | "disputed" | "refunded" | "cancelled" | "failed";
};
export type ServiceEvent = { type: "service"; service: string; state: "checking" | "live" | "paused" | "problem" | "retired"; reason?: string };
export type AskEvent = { type: "ask"; ask: string; kind: AskKind; state: AskState };
/** working: they ended while the bot has a job in hand, which it still finishes. */
export type LimitsEvent = { type: "limits"; id: string | null; state: "set" | "ended" | "off"; by?: LimitsEnd; working?: true };
/** Written only once the settlement is finalized on the chain. Key: "paid:" + signature. */
export type PaidEvent = {
  type: "paid"; signature: string; slot: number; paidAt: number | null; job: string; task: string; from: "open" | "service";
  title: string;
  /** What reached the bot's wallet. */
  amount: Amount;
  /** The marketplace's share, when it is known. */
  fee: Amount | null;
  /** What the person gets of it (receipt.ts). Older ones have none. */
  receipt?: string;
};
/** The same for money the bot paid out. Key: "spent:" + signature. `order` only tells receipts apart, `market_buy` does not know it. */
export type SpentEvent = { type: "spent"; signature: string; slot: number; paidAt: number | null; order: string; task?: string; title: string; amount: Amount; receipt?: string };
export type BotEventBody =
  | RunEvent | StepEvent | WorkEvent | OrderEvent | ServiceEvent | AskEvent | LimitsEvent | PaidEvent | SpentEvent;
export type BotEvent = { seq: number; at: number; key: string } & BotEventBody;

export interface EventStore {
  /** Written and flushed when it returns. A key that is there already: nothing is written and `fresh` is false. */
  add(key: string, body: BotEventBody): { event: BotEvent; fresh: boolean };
  has(key: string): boolean;
  /** Completes an event that was written without all its facts. It keeps its key, its time and its place, and is not new. */
  complete(key: string, facts: Partial<BotEventBody>): void;
  since(seq: number, limit?: number): BotEvent[];
  /** The newest first. */
  last<T extends BotEvent["type"]>(type: T, limit?: number): Extract<BotEvent, { type: T }>[];
}

// -------------------------------------------------------------- notices

/** A status answer can also carry one extra reminder about a full wallet. */
export const MAX_NOTICE_IDS = 20;
export type NoticeKind = "paid" | "spent" | "answered" | "turned_down" | "limits_ended" | "attention";
/** Said once in the chat, then only in the history. */
export interface Notice { id: string; kind: NoticeKind; at: number; text: string }

export interface NoticeBook {
  /** The id is the key of the event it is made from. Known already: nothing happens. */
  add(notice: Omit<Notice, "at">): void;
  /** What the next answer carries. Stays until the connector says it was written. */
  pending(limit?: number): Notice[];
  /** How many were not said yet, or whether this one was not. Holds none of them back. */
  unsaid(id?: string): number;
  shown(ids: string[]): void;
  /** Something else says it now, so nobody hears it any more. Its text, or null where somebody heard it already or is about to. */
  drop(id: string): string | null;
}

// ---------------------------------------------------------------- tools

export const ERROR_WORDS = [
  "not_set_up", "starting", "offline", "off", "over_limit", "asked", "declined", "expired", "changed", "taken", "gone",
  "busy", "low_money", "bad_input", "unknown_outcome", "failed",
] as const;
export type ErrorWord = (typeof ERROR_WORDS)[number];
export type Again = "now" | "later" | "never";

/** The one error the parts pass to each other. `message` is safe to show in a chat. */
export class BotFailure extends Error {
  constructor(readonly error: ErrorWord, message: string, readonly again: Again = "never", readonly data?: Record<string, unknown>) {
    super(message);
    this.name = "BotFailure";
  }
}
/** No answer this moment, for example on a busy connection. Nothing was sent, and a few seconds later the same step can go through. */
export class NoAnswer extends BotFailure {
  constructor(message: string) { super("busy", message, "later"); }
}

export type ToolAnswer = (
  | { ok: true; text: string; data?: Record<string, unknown> }
  | { ok: false; error: ErrorWord; message: string; again: Again; data?: Record<string, unknown> }
) & { notices?: Notice[]; /** For the connector alone, as `over`: the questions of `standing` that are answered or gone. */ card?: Card; over?: string[];
  /** For the connector alone: the terms shown by an exact search in the wallet. */ look?: SeenService;
  /** What a look at something says when the question that came with it cannot be put. It never leaves the background part. */ unasked?: ToolAnswer };

/** A question on a card in the chat (cards.ts). The person sees `text`, and no model ever sees `mark`. */
export interface Card {
  ask: string;
  /** Our own lines alone, never the words of others. */
  text: string;
  /** What a tap is for: exactly these figures. */
  mark: string;
  /** The answer in words for as long as the card stands there. */
  beside: string;
  /** Only a tap is a yes to it. */
  only: boolean;
}

/** Ends every tool description: of a wallet with a passphrase of its owner, and of one that is decided about in the chat. */
export const CANNOT_APPROVE =
  "It cannot approve, unlock, change limits or move money outside them. Only the person in this chat can, on the AgenC screen.";
export const THEY_DECIDE =
  "What needs the person's word comes back with its figures and state asked. Tell them, end your turn, then bring their answer with market_answer. Never answer for them. Write to them as people do on a phone: at most three plain sentences, nothing bold, no list.";

export interface ToolCall {
  /** One connector process: one bot or chat. */
  session: string;
  /** The client's own id for this call. Repeated when a call is delivered again. */
  call: string;
  signal: AbortSignal;
  /** market_buy: the service as market_find showed it last in this conversation. */
  seen?: SeenService | undefined;
  /** This client shows questions on cards. tapped: a person has answered one there, so money needs a tap (background/chat.ts). */
  cards?: "shown" | "tapped" | undefined;
  /** market_answer: the person tapped on the card with this mark. `ms`: so long a call waits for what becomes of it. Without it nobody does. */
  tap?: { mark: string; ms?: number | undefined } | undefined;
  /** market_answer: so long ago the question came into the chat, when the call that asked it waited for a tap first. */
  told?: number | undefined;
  /** When the answer has to be there, by `performance.now()`. */
  until?: number | undefined;
  /** When it came, by the clock on the wall (`sleptIn`). */
  begun?: number | undefined;
}

/** The person's own answer, brought by the chat. show: only the figures, again. */
export type ChatWord = "yes" | "no" | "show";
/** What the person decides in the chat. Only for a wallet that AgenC keeps open itself (store/key.ts). */
export interface ChatDesk {
  /** A yes counts for the figures that were told last in this conversation, and for no others. */
  answer(input: { ask: string; answer: ChatWord }, call: ToolCall): Promise<ToolAnswer>;
  /** One owner method with the kept passphrase, for what the person's words name and what spends nothing, such as a backup. */
  readonly run: OwnerRun;
}

export interface BotTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  /** Without who decides: the registry adds it. */
  description: string;
  /** Its answers name addresses on purpose, such as where the person wants money sent. No other tool's do. */
  addresses?: true;
  /** Longest text of its answers. Default: MAX_TEXT. */
  maxText?: number;
  input: S;
  readOnly: boolean;
  /** Runs in the background part, only once AgenC is set up. */
  run(ctx: BotContext, args: z.infer<z.ZodObject<S>>, call: ToolCall): Promise<ToolAnswer>;
  /** Runs in the connector itself: reading what is public. */
  local?(args: z.infer<z.ZodObject<S>>, call: ToolCall): Promise<ToolAnswer>;
}
/** Longest answer of any tool. */
export const TOOL_MS = 50_000;
/** The computer slept in the middle of this call, for longer than any chat waits. So its answer reaches nobody, and what it would have told goes with the next one. */
export const sleptIn = ({ begun }: Pick<ToolCall, "begun">, now: number): boolean => begun !== undefined && now - begun > 2 * TOOL_MS;
export const MAX_TEXT = 900;

// ------------------------------------------------------- what is going on

export interface BotStatus {
  messageAllowance?: import("./allowance.js").Allowance | null;
  messages?: true;
  /** Of the program that answers. */
  version: string;
  /** The release key signed a newer one than that. It comes only when the person asks for it. */
  newerVersion?: string;
  setup: boolean;
  /** The bot's wallet, where money goes in. Only where the person decides in the chat: a wallet with a passphrase shows its address on the AgenC screen. */
  wallet?: string;
  /** The wallet service answers. */
  ready: boolean;
  offline: boolean;
  /** The balance is still being read. What stands here is the one from before. */
  balanceLate?: true;
  network: "mainnet" | "sandbox";
  /** usdc null: it was not read just now. That is never the same as nothing. */
  /** Exact. `solWorth`: the dollars of `sol`, where its price is known. */
  purse: { usdc: string | null; sol: string; solWorth?: string; heldUsdc: string; heldSol: string; known: boolean } | null;
  limits: LimitsView | null;
  /** Whether the bot may take paid jobs. Left out while it is not known. */
  registered?: boolean;
  /**
   * `next`: what comes next, and who does it. `busy`: the bot or AgenC still has to do something for it.
   * `atWork`: a conversation asked for it in the last five minutes, so it is no job for another one.
   * `task`: its address on the marketplace. `deposit`: for as long as it is out, so not after a first delivery.
   */
  jobs: { job: string; task?: string; title: string; state: string; next?: string; busy?: boolean; atWork?: boolean; deliverBy: number | null; finishBy?: number | null; pay: string; deposit?: string }[];
  /** out: the next step is somebody else's. task: its address on the marketplace, once it has one. link: its public page, for a posted job. */
  orders: { order: string; title: string; state: string; price: string; until: number | null; delivery?: boolean; out?: boolean; task?: string; link?: string; worker?: string }[];
  /** waits: it is on offer, or would be, as long as a bot waits for orders. stays: it is there also during a sleep, and a routine looks for its orders. busy: it is off offer for the job in hand only. look: an order can have come that nobody has seen, during a sleep or in the last seconds before it went off offer. */
  services: { service: string; name: string; state: string; price: string; text: string; waits: boolean; stays?: boolean; busy?: boolean; look?: boolean }[];
  asks: { id: string; kind: AskKind; title: string; until: number }[];
  /** Answered with yes, and nobody can say yet how it ended. */
  pending?: { id: string; kind: AskKind; title: string }[] | undefined;
  /** The last payments that are final, in and out, and the money that was sent out, the newest first. `signature` and `slot` are where the network has it, `task` what it was for. */
  paid: { way: "received" | "sent"; title: string; amount: string; at: number; task?: string; signature?: string; slot?: number }[];
  /** Deposits of jobs in hand that are out. They come back with the delivery. `purse.held` counts orders only. */
  deposits: Amount[];
  /**
   * The newest backup file on this computer. safe: the owner said that it is on another device, and nothing is missing in it.
   * Of one that was made in the chat nobody knows, so this is what it takes, in words.
   * older: made before the newest wallet or service, a new one is needed.
   */
  backup: { file: string; madeAt: number; safe: boolean | string; older: boolean } | null;
  /** The owner's screen is open: the program in it answered just now. A window alone does not count. */
  screen: boolean;
}

// -------------------------------------------------------------- modules

export interface BotPaths {
  home: string; config: string; machineKey: string;
  /** The passphrase AgenC made for a wallet that is looked after in the chat. A wallet with a passphrase of its owner has none. */
  ownerKey: string;
  wallet: string; events: string; notices: string; asks: string; takeJobs: string;
  /** What was told of the open questions, for a yes after a restart (store/told.ts). */
  told: string;
  jobs: string; backups: string; log: string;
  /** The words of others, as strangers.ts keeps them. It stays when another wallet takes the place of this one: the chats stay too. */
  strangers: string;
  /** The chat clients in which a person has tapped on a card (cards.ts). */
  cards: string;
  /** The person's own Solana connection, when there is one, and this installation's anonymous id. */
  connection: string; installId: string;
  run: string; lock: string; socket: string; walletSocket: string; alive: string; waiting: string; box: string;
}

/** Public facts only. */
export interface BotConfig {
  v: 1; version: string; network: "mainnet" | "sandbox"; createdAt: number;
  /** For the passphrase secret, 32 bytes in hex. Made from the owner's address (owner/secret.ts). */
  ownerSalt: string;
  agentId: string;
  /** The bot's wallet, the address its deposits and pay go through. */
  bot: string;
  /** The owner's wallet. */
  owner: string;
}

export type Finality =
  | { state: "finalized"; slot: number; at: number | null }
  | { state: "pending" | "failed" | "unknown" };

/** Which conversations wait for work now. Orders and jobs are claimed only while somebody does. */
export interface Presence {
  /** This conversation waits for any job for the next 90 seconds. */
  wait(session: string): void;
  leave(session: string): void;
  waiting(): string[];
  /** A call that waits for work is open from now until what this returns is called. */
  here(): () => void;
  /** The last moment somebody waited: now, while such a call is open. Null: nobody yet. */
  seen(): number | null;
}

export interface BotContext {
  readonly network: BotConfig["network"];
  readonly agentId: string;
  readonly bot: string;
  readonly paths: BotPaths;
  now(): number;
  /** Aborted when the background part stops. */
  readonly signal: AbortSignal;
  /** The bot's own connection: it can only do what an agent may. */
  readonly wallet: WalletClient;
  /** An owner connection the wallet service refuses for everything outside its free list: reads, quotes, no, off. */
  readonly reader: WalletClient;
  limits(): Promise<LimitsView>;
  finality(signature: string): Promise<Finality>;
  readonly events: EventStore;
  readonly notices: NoticeBook;
  readonly asks: AskBook;
  readonly presence: Presence;
  /** What market_status and the owner's screen show, from every module. */
  status(anew?: boolean): Promise<BotStatus>;
  /** Missing: this wallet is decided about on the AgenC screen. */
  readonly chat?: ChatDesk;
  /**
   * Another wallet takes the place of this one: the one of a backup, or with null a new one. AgenC looks after it, so it is
   * decided about in the chat. What is here goes aside, nothing is deleted. The wallet service is closed meanwhile, this
   * process ends right after the answer, and the next call starts with the other wallet.
   */
  replace(source: BackupSource | null, whichBot?: Making["whichBot"]): Promise<{ config: BotConfig; aside: string | null }>;
  /** Whether an address or a recovery code stands in the words of others that came through here, or in their files (strangers.ts). No money is sent to one, and no wallet comes from one. */
  strange(wanted: string): boolean;
  /**
   * What others did by now about jobs and orders that wait for them, payments too. After a sleep the next look of the background
   * part is up to a minute away. False: nothing waited for them. Rejects at the end when some of it could not be read: then the rest
   * is known, and that not.
   */
  news(scope?: "earnings"): Promise<boolean>;
  /** One at a time per key, in order: for steps that must not overlap, such as two orders. */
  alone<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** The wallet service said that something changed. Not a reason to read everything again at once. */
  onWallet(listener: (event: WalletEvent) => void): () => void;
  log(line: string): void;
}

/**
 * How soon a module wants its next tick. quick: a step is open and will move on by itself (15 seconds).
 * slow: work in hand that only time or somebody else moves (5 minutes). idle: nothing. Reads cost the marketplace's limits.
 */
export type Pace = "quick" | "slow" | "idle";

export interface BotModule {
  name: string;
  tools: BotTool[];
  // Each kind has its own data type, which only its module knows.
  asks?: AskHandler<never>[];
  /** Once the wallet service is open and open steps were looked up. Again after the wallet service was started anew. */
  start?(ctx: BotContext): Promise<void>;
  /**
   * After sleep, or after the connection to the wallet service was made again. No quote or deadline from before holds. Somebody
   * waits for their first answer then, so nothing is read here: a tick follows as soon as that answer is out.
   */
  wake?(ctx: BotContext): Promise<void>;
  /**
   * Looks after open steps and work in hand. Every 15 seconds while a module is quick, a bot waits for work or the
   * owner's screen is open, else every 5 minutes, else not at all. Never twice at once.
   */
  tick?(ctx: BotContext): Promise<void>;
  /** Asked after every tick and every tool call. Without it: idle. */
  pace?(ctx: BotContext): Pace;
  status?(ctx: BotContext): Promise<Partial<BotStatus>>;
  /** Reads anew what waits for somebody else, no more than the status shows. Sends nothing. False: nothing does. Rejects when something of it could not be read. */
  news?(ctx: BotContext): Promise<boolean>;
  /** A delivered job for which this computer has yet to record the final receipt. Local state only. */
  awaitingPay?(ctx: BotContext): boolean;
  /** Why the payment for one of its orders went out without a yes, behind the usual words. Null: the person heard of it before. Undefined: no order of its own. */
  whyPaid?(ctx: BotContext, job: string): string | null | undefined;
  /** The deposit that came back with the delivery of one of its jobs (`job`: its short name). Undefined: no job of its own. */
  depositBack?(ctx: BotContext, job: string): Amount | undefined;
}

// -------------------------------------------------------------- channel

export type ClientRole = "connector" | "owner" | "cli";
/** What a connector, the owner's screen or the command line may ask the background part. */
export interface ChannelMethods {
  /** Connector only. Check for wallet-managed activity under the grant lock. */
  "money.ready": { params: Record<string, never>; result: { ready: true; seller?: true } };
  status: { params: Record<string, never>; result: BotStatus };
  /** Only the connector sets what stands beside `args`. A model has no way to it. `standing`: questions of which it still shows a card. */
  "tool.call": { params: { name: string; args: Record<string, unknown>; call: string; session: string; standing?: string[] } & Pick<ToolCall, "seen" | "cards" | "tap" | "told">; result: ToolAnswer };
  "notice.shown": { params: { ids: string[] }; result: Record<string, never> };
  /** For a tool that runs in the connector itself: what others did meanwhile goes out with its answer too. `late`: not all of it is read yet. */
  news: { params: Record<string, never>; result: { notices: Notice[]; late: boolean } };
  stop: { params: Record<string, never>; result: Record<string, never> };
  "owner.state": { params: Record<string, never>; result: OwnerState };
  /** Tests only: a wallet without the owner's screen. The program people install refuses it, setup is in owner/making.ts. */
  "owner.enroll": { params: { secret: string }; result: OwnerState };
  /** `secret` everywhere: base64 of the 32 bytes made from the passphrase (owner/secret.ts). There is no unlocked state. */
  "owner.change": { params: { secret: string; next: string }; result: OwnerState };
  /** One owner method of the wallet service: top up, send out, backup. */
  "owner.run": { params: { secret: string; method: WalletMethod; params: unknown; liftMessagesLimit?: true }; result: unknown };
  /** Any read of the wallet service's free list, for the screen. */
  "owner.read": { params: { method: WalletMethod; params: unknown }; result: unknown };
  /** The Solana connection: AgenC's own, or one of the owner's. Its address can hold a key, so only the host is ever told. */
  "connection.get": { params: Record<string, never>; result: { own: boolean; host: string } };
  /** Null: back to AgenC's. Checked before it is kept, then the wallet service starts again with it. */
  "connection.set": { params: { secret: string; url: string | null }; result: { own: boolean; host: string } };
  "asks.list": { params: Record<string, never>; result: { asks: Ask[] } };
  "asks.quote": { params: { id: string }; result: { ask: Ask; quote: Quote | null; changed: boolean } };
  /** One yes. Several are sent one after the other, each with the secret. `changed`: nothing was sent, look at `quote` again. */
  "asks.approve": { params: { id: string; quoteId: string; secret: string; question?: string }; result: { ask: Ask; quote: Quote | null; changed: boolean } };
  "asks.decline": { params: { id: string }; result: { ask: Ask } };
  /** After a no: open what the owner chose in its place. It sends nothing, the new request has a quote and a yes of its own. */
  "asks.instead": { params: { id: string; choice: string; words: string }; result: Ask };
  "limits.get": { params: Record<string, never>; result: LimitsView };
  "limits.set": { params: { limits: LimitsInput; secret: string }; result: LimitsView };
  "limits.off": { params: Record<string, never>; result: LimitsView };
  "events.since": { params: { seq: number; limit?: number }; result: { events: BotEvent[] } };
}
export type ChannelMethod = keyof ChannelMethods;

export interface OwnerState {
  /** The owner's wallet is sealed with a passphrase. */
  enrolled: boolean;
  /**
   * For making the secret from the passphrase. It follows from the owner's address, so it is there before setup, and a
   * new passphrase or a restore keeps it.
   */
  salt: string;
  /** After wrong tries: no try counts before this time. */
  waitUntil: number | null;
  /** Null until setup is complete. */
  config: BotConfig | null;
}

export interface BotClient {
  call<M extends ChannelMethod>(method: M, params: ChannelMethods[M]["params"], options?: { signal?: AbortSignal; timeoutMs?: number }):
    Promise<ChannelMethods[M]["result"]>;
  close(): void;
}

// ----------------------------------------------- the guard of the wallet service

/** Names in `overview.capabilities`. The background part refuses a wallet service that lacks one of them. */
export const GUARD_CAPABILITIES = ["owner-guard-v1", "standing-limits-v1", "by-hand-v1", "finality-v1"] as const;

/** Methods the wallet service has beside the ones Desktop uses. Built in agenc-protocol with these names and shapes. */
export interface GuardMethods {
  /** Free. waitUntil: after five wrong tries no secret is looked at before this time. */
  "owner.state": { params: Record<string, never>; result: { enrolled: boolean; waitUntil: number | null } };
  /** Only once. Seals the main key under the secret. */
  "owner.enroll": { params: { secret: string }; result: unknown };
  /** NOT_ALLOWED when it is wrong. */
  "owner.check": { params: { secret: string }; result: unknown };
  "owner.change": { params: { secret: string; next: string }; result: unknown };
  "owner.run": { params: { secret: string; method: string; params: unknown }; result: unknown };
  /** Only inside owner.run. */
  "limits.set": { params: { agentId: string; limits: LimitsInput }; result: LimitsView };
  "limits.get": { params: { agentId: string }; result: LimitsView };
  "limits.off": { params: { agentId: string }; result: LimitsView };
  /** For the agent's own connection. */
  "limits.mine": { params: Record<string, never>; result: LimitsView };
  /** For the agent's own connection: its own pending work quote, when the limits cover it. Else APPROVAL_REQUIRED and the quote stays. */
  "work.apply": { params: { id: string }; result: { approved: boolean } };
  /** In the order asked, at most 64. */
  "chain.finality": { params: { signatures: string[] }; result: { rows: ({ signature: string } & Finality)[] } };
}
export type GuardMethod = keyof GuardMethods;
