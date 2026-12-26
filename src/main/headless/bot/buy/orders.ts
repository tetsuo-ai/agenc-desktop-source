/**
 * The orders the bot was asked for: what was wanted, and which wallet key each try had.
 *
 * Money is not kept here. The wallet's journal says what was sent, paid or came back. This file only remembers what
 * the wallet does not: a wish that still waits for the owner after its quote ran out, and the key it was sent under.
 * It is written before the wallet is asked, so an order whose answer got lost is found again by that key.
 *
 * Only the background process writes it, under its lock.
 */
import { createHash } from "node:crypto";
import type { Amount } from "../contract.js";
import { shortId } from "../ids.js";
import { readWhole, writeWhole } from "../store/lines.js";
import type { Wish } from "./wish.js";

/**
 * `asked` waits for the owner, `sending` is with the wallet and not confirmed yet. The others say where the job is on
 * the marketplace, or how the order ended.
 */
export type OrderState = "asked" | "sending" | "placed" | "taken" | "delivered" | "changes" | "turned_down" | "disputed"
  | "paid" | "refunded" | "cancelled" | "declined" | "expired" | "failed";
/** The next step is somebody else's. */
export const OUT: ReadonlySet<OrderState> = new Set(["placed", "taken", "changes"]);
export const ENDED: ReadonlySet<OrderState> = new Set<OrderState>(["paid", "refunded", "cancelled", "declined", "expired", "failed"]);

export interface Try {
  /** The wallet makes at most one job by it, however often it is asked. */
  key: string;
  /** Unix seconds. The wallet binds it to the key, so asking again repeats it. */
  deadline: number;
  at: number;
  /** The wallet's job, and its quote while that waits for the owner. */
  job?: string;
  approval?: string;
  /** The wallet refused a yes to that quote, because its figures are from another moment. It would refuse every other yes to it too. */
  stale?: boolean;
  /** Known to be over with nothing sent. */
  over?: "declined" | "expired" | "failed" | "withdrawn";
  /** The most that leaves the bot's wallet for it, from the quote. */
  costs?: Amount[];
}

/** One delivery of a contest that gets the prize, and those that are turned down. */
export interface Choice { winner?: string; out: string[] }

/** A step that signs, by its name in the event store, from before it is sent until its end is known. */
export interface Step {
  id: string;
  what: "hire" | "post" | "cancel" | "pay" | "changes" | "turn_down";
  at: number;
  /** The delivery it was about. */
  payBy?: number | undefined;
}

export interface Order {
  id: string;
  /** The caller's name for this purchase, or one made from what it asks. */
  operation: string;
  /** The caller named it. By that name it is one purchase for good, however often it is asked for. */
  named?: true;
  /** What was asked for, to know the same wish again. */
  digest: string;
  /** The words of the call that asked for a hire. They find it again when the service itself cannot be read any more. */
  words?: string;
  /** The conversation that asked, and the calls that did: one delivered twice is one order. */
  by: string;
  calls: string[];
  /** Nobody named a price for this hire. The owner decides about it, also inside the limits. */
  unpriced?: true;
  /** The bot's own words to the owner. */
  reason: string;
  createdAt: number;
  wish: Wish;
  tries: Try[];
  /** Counts the requests to the wallet and the changes of state: parts of the keys in the event store. */
  sends: number;
  step: number;
  state: OrderState;
  since: number;
  /** One sentence on what stands in the way, or why it ended. */
  why?: string;
  /** The bot called it off: a refund is then a cancel. */
  cancelled?: true;
  /** Its address on the marketplace, and the wallet of whoever took it. */
  task?: string;
  worker?: string;
  /** The marketplace's share, from the quote. */
  feeBps?: number | undefined;
  /** Unix ms: when the delivery is due, when it is paid by itself, when a turn-down is settled. */
  due?: number;
  payBy?: number | undefined;
  ruleBy?: number | undefined;
  /** The step whose end is not known yet. An update of AgenC waits for that end. */
  op?: Step;
  /** The reminders given for `payBy`, and the delivery the bot has read. */
  reminded?: number;
  readFor?: number;
  /** How many parts of it were fetched, one after the other. */
  readTo?: number;
  /** How often the owner said no to paying the delivery under review, and whether the chat heard that it is still paid by itself. */
  refused?: { times: number; told?: true };
  /**
   * The files a delivery came without. The wallet sends it back by itself, and nothing is asked and said meanwhile.
   * `last`: it does not go back any more, so the owner has to turn it down.
   */
  short?: { at: number; files: string; last?: true };
  /** The delivery only says that the work was not done. The owner is asked whether it goes back, and the bot never pays it alone. */
  declined?: true;
  /** The stars it got. They are given once. */
  rated?: number;
  /** A contest: the ids of its deliveries in the order they came, each keeps its number, and how many can be chosen now. */
  deliveries?: string[];
  there?: number;
  /** A yes to one of them, or to turning some down, that is being carried out: what the rest of its steps may cost in lamports, and whether the first one went out. */
  choosing?: Choice & { most: string; begun?: true };
  /** Changes were asked for, so what comes next is a new version. */
  again?: true;
  /** How often somebody took it and gave it back, as far as the chat knows. */
  givenBack?: number;
  /** The time of its state was over when the marketplace was read last, so it ends by itself. */
  over?: true;
  /** The newest notice about it, and the one that said how it ends because its time was over, with the time. */
  news?: string;
  ends?: string;
  endsAt?: number;
  /** The money did not come back by itself soon after that. So whoever asks hears that, and its end is told too. */
  late?: true;
  /** Changes were asked for as often as the marketplace allows. This delivery can only be paid or turned down. */
  final?: true;
  /** The settlement is known but not announced yet: its receipt waits for the chain to be final. */
  receipt?: "open" | "done";
  /** Lamports the whole order cost beside its price. Known once its deposits are back: for a hire an hour after the payment. */
  cost?: string;
  /** Since when that is waited for. */
  counting?: number;
}

export const isContest = ({ wish }: Order): boolean => wish.kind === "post" && wish.entries !== undefined;
/** Nothing about it is open any more: no receipt, no step without an end, no deposit that is still out. */
const settled = (order: Order): boolean => ENDED.has(order.state) && order.receipt !== "open" && order.op === undefined && order.counting === undefined;
/** Ended orders kept with their text. Older ones are still in the wallet's own list. */
const KEEP_ENDED = 200;

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const digestOf = (...parts: unknown[]): string => digest(parts);
export const wishDigest = (wish: Wish): string => digest(Object.entries(wish).sort(([a], [b]) => (a < b ? -1 : 1)));

/** A stable name in UUID form: the same input is the same purchase, also when this file was lost. */
export function operationOf(...parts: string[]): string {
  const hex = digest(parts);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
export const tryKey = (operation: string, n: number): string => `buy:${operation}:${n}`;

export class OrderBook {
  readonly #file: string;
  #orders = new Map<string, Order>();
  /** How many orders for a wish are not kept any more. Their keys stay taken: the wallet would answer with the old purchase. */
  #gone: Readonly<Record<string, number>> = {};

  /** A damaged file is an error, never an empty book: nothing is sent while it is not known what was. */
  constructor(file: string) {
    this.#file = file;
    const kept = readWhole<{ v: 1; orders: Order[]; gone?: Record<string, number> }>(file);
    for (const order of kept?.orders ?? []) this.#orders.set(order.id, order);
    this.#gone = kept?.gone ?? {};
  }

  /** By its own name, or by the one its payment carries (made from the wallet's job). */
  get(id: string): Order | undefined {
    return this.#orders.get(id) ?? this.all().find(order => order.tries.some(last => last.job && shortId("order", last.job) === id));
  }
  /** Newest first. */
  all(): Order[] { return [...this.#orders.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1)); }
  open(): Order[] { return this.all().filter(order => !settled(order)); }
  /** The newest order that asks for exactly this. */
  same(wish: string): Order | undefined { return this.all().find(order => order.digest === wish); }
  /** The newest open hire that was asked for in just these words. */
  hired(words: string): Order | undefined { return this.all().find(order => order.words === words && !ENDED.has(order.state)); }
  /** An open order that was found on the marketplace and asks for the same. Its times are not known there, so its text and its price decide. */
  found(wish: Wish): Order | undefined {
    const what = (of: Wish) => JSON.stringify([of.kind, of.kind === "hire" ? of.service : "", of.brief, of.price.asset, of.price.units]);
    return this.all().find(order => order.tries.at(-1)?.key === "" && !ENDED.has(order.state) && what(order.wish) === what(wish));
  }
  /** How often exactly this was ordered. */
  times(wish: string): number { return (this.#gone[wish] ?? 0) + this.all().filter(order => order.digest === wish).length; }

  /** On disk before it returns: what follows may send money. */
  save(order: Order): void {
    const next = new Map(this.#orders).set(order.id, structuredClone(order));
    const ended = [...next.values()].filter(settled).sort((a, b) => b.createdAt - a.createdAt);
    const gone = { ...this.#gone };
    for (const old of ended.slice(KEEP_ENDED)) {
      next.delete(old.id);
      gone[old.digest] = (gone[old.digest] ?? 0) + 1;
    }
    writeWhole(this.#file, JSON.stringify({ v: 1, orders: [...next.values()], gone }) + "\n");
    this.#orders = next;
    this.#gone = gone;
  }
}
