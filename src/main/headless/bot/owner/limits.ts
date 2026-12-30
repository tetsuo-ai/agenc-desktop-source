/**
 * What the bot may do alone. The page starts from low figures, says in one
 * line what they put at risk, and saves only under the passphrase. The wallet
 * service keeps and checks the limits, not this screen. They hold for what the
 * bot does with AgenC, so the page also says what can be lost at all.
 */
import { MESSAGES_LIMITS, MESSAGES_WARNING, requireUnrestricted } from "../money-policy.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import { BotFailure, MAX_LIMITS_MS, OFFERED_KINDS, type Ask, type BotContext, type LimitsEnd, type LimitsInput, type LimitsView, type OwnerRun, type WorkKind } from "../contract.js";
import { centsWords, sol, words } from "../money.js";
import { when } from "../words.js";
import { afterChange } from "./bar.js";
import { Interrupted, type Body, type Line } from "./pages.js";
import { span } from "./text.js";
import { PAGE_IDLE_MS, why, withPassphrase, type App } from "./yes.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

const KIND_WORDS: Readonly<Record<WorkKind, string>> = {
  text: "answers in words", files: "answers with files", pull_request: "pull requests on GitHub",
  contest: "contests, where only one is paid", service: "orders for its own services",
};

/**
 * Limits can have been saved with a kind that nobody offers any more (`OFFERED_KINDS`). They count without it, and where it
 * was the only one they allow no work and say why.
 */
export function offered(view: LimitsView): LimitsView {
  const work = view.limits?.work, kinds = work?.kinds.filter(kind => OFFERED_KINDS.some(one => one === kind)) ?? [];
  if (!work || kinds.length === work.kinds.length) return view;
  return { ...view, limits: { ...view.limits!, work: kinds.length > 0 ? { ...work, kinds } : null },
    ...(kinds.length === 0 && { note: "The limits allow only jobs that need a pull request on GitHub, and the bot takes no such jobs for now." }) };
}

/** Low on purpose: enough for a first day, small enough to lose. */
export function firstLimits(now: number): LimitsInput {
  return {
    until: now + 24 * HOUR,
    networkLamports: "20000000",
    work: { kinds: ["text", "service"], jobs: 3, perJobCents: 100, totalCents: 200, minPayCents: 50 },
    buy: null,
  };
}
const FIRST_BUY: NonNullable<LimitsInput["buy"]> = { orders: 2, perOrderCents: 200, totalCents: 400, payAlone: false };
/** What the bot asks for in the chat when nothing held before: a week of small jobs. */
const FIRST_WORK: NonNullable<LimitsInput["work"]> = { kinds: ["text", "files", "service"], jobs: 10, perJobCents: 100, totalCents: 300, minPayCents: 50 };
const FIRST_NETWORK = "50000000";

const several = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The most that can be gone by the bot's own steps under these limits when everything goes wrong. */
export const mostAtRisk = (limits: LimitsInput): string =>
  `${centsWords((limits.work?.totalCents ?? 0) + (limits.buy?.totalCents ?? 0))} and ${words(sol(limits.networkLamports))}`;

/** The limits, one line for each part. `idle`: that part allows nothing. */
export function limitsLines(limits: LimitsInput, now: number): { label: string; value: string; idle?: true }[] {
  const { work, buy } = limits;
  return [
    { label: "Work", ...(work === null && { idle: true as const }), value: work === null ? "takes no jobs"
      : `up to ${several(work.jobs, "job")} that ${work.jobs === 1 ? "pays" : "pay"} ${centsWords(work.minPayCents)} or more. Puts down at most ${centsWords(work.perJobCents)} for one and ${centsWords(work.totalCents)} together. Kinds: ${work.kinds.map((kind) => KIND_WORDS[kind]).join(", ")}` },
    { label: "Buying", ...(buy === null && { idle: true as const }), value: buy === null ? "orders nothing"
      : `up to ${several(buy.orders, "order")}, at most ${centsWords(buy.perOrderCents)} each and ${centsWords(buy.totalCents)} together. ${buy.payAlone ? "Pays for deliveries by itself" : "You say yes to each payment"}` },
    { label: "Network", value: `at most ${words(sol(limits.networkLamports))}` },
    // To the nearest minute: somebody who said three days does not read of two days and 23 hours.
    { label: "Until", value: `${when(limits.until)}${limits.until > now ? `, for ${span(limits.until - now + 30_000)}` : ", which is over"}` },
  ];
}

/** The key of the bot's wallet lies on the same computer, and no limit holds a program that takes it. */
export const MOST_EVER = "What the bot's wallet holds is the most your bot can ever lose.";

/** What can be lost comes first: on a narrow window the end of a long page stands on its second part. */
const limitsWords = (limits: LimitsInput, now: number): Line[] => [
  { text: `These limits put at most ${mostAtRisk(limits)} at risk.`, tone: "strong" },
  ...limitsLines(limits, now).map(({ label, value }): Line => ({ text: `${label.padEnd(8)} ${value}`, hang: 9 })),
];

/** What is wrong with these limits, for the person, or null. The wallet service checks them again. */
export function limitsProblem({ work, buy, until, networkLamports }: LimitsInput, now: number): string | null {
  if (work === null && buy === null) return "Allow work or buying, or turn everything off instead.";
  if (until <= now + 60_000) return "The time is over. Choose a later end.";
  if (until > now + MAX_LIMITS_MS) return "Limits last 31 days at most.";
  if (BigInt(networkLamports) <= 0n) return "Every step costs a little SOL. Allow some for the network.";
  if (work && work.kinds.length === 0) return "Choose at least one kind of work.";
  if (work && work.perJobCents > work.totalCents) return "One job may not put down more than all of them together.";
  if (buy && buy.perOrderCents > buy.totalCents) return "One order may not cost more than all of them together.";
  return null;
}

type Read<T> = (text: string) => T | null;
/** "0.02" as lamports, or null: no number, nothing, or finer than SOL goes. */
export const readSol: Read<string> = (text) => {
  const match = /^(\d{1,6})(?:[.,](\d{1,9}))?\s*(?:SOL)?$/i.exec(text.trim());
  const units = match ? BigInt(match[1]! + (match[2] ?? "").padEnd(9, "0")) : 0n;
  return units > 0n ? units.toString() : null;
};
/** "2", "2.5" or "2.50 USDC" as cents, or null when it is no such amount. */
export const readCents: Read<number> = (text) => {
  const match = /^\$?\s*(\d{1,6})(?:[.,](\d{1,2}))?\s*(?:USDC)?$/i.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
};
const count: Read<number> = (text) => /^[1-9]\d{0,2}$/.test(text.trim()) ? Number(text.trim()) : null;

/** Ask for one number until it is one. Null keeps the one that stands there `now`. */
async function figure<T>(app: App, title: string, now: string, example: string, read: Read<T>): Promise<T | null> {
  let trouble: string | null = null;
  for (;;) {
    const answer = await app.ui.field({
      title, body: [...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]), `Now: ${now}`, `Example: ${example}`],
      label: "New number", hidden: false, max: 24, idleMs: PAGE_IDLE_MS, hint: (_length, note) => note ?? "",
    });
    if (answer === null) return null;
    const value = read(answer.toString("latin1"));
    if (value !== null) return value;
    trouble = "Please type a number like the one in the example.";
  }
}

async function changeWork(app: App, start: LimitsInput): Promise<LimitsInput> {
  let limits = start;
  for (;;) {
    const work = limits.work;
    if (work === null) return limits;
    const pick = await app.ui.choose<"jobs" | "each" | "all" | "pay" | "kinds" | "off" | "back">({
      title: "Work for others", body: ["A job asks for a deposit. It comes back with the delivery and is lost without one."],
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: `Jobs: ${work.jobs}`, value: "jobs" },
        { key: "2", label: `Most to put down for one job: ${centsWords(work.perJobCents)}`, value: "each" },
        { key: "3", label: `Most to put down together: ${centsWords(work.totalCents)}`, value: "all" },
        { key: "4", label: `Least pay for a job: ${centsWords(work.minPayCents)}`, value: "pay" },
        { key: "5", label: `Kinds: ${work.kinds.length} of ${OFFERED_KINDS.length}`, value: "kinds" },
        { key: "6", label: "Take no jobs", value: "off" },
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: 6,
    });
    if (pick === "back") return limits;
    if (pick === "off") return { ...limits, work: null };
    if (pick === "kinds") limits = { ...limits, work: { ...work, kinds: await chooseKinds(app, work.kinds) } };
    else if (pick === "jobs") limits = { ...limits, work: { ...work, jobs: await figure(app, "How many jobs?", String(work.jobs), "3", count) ?? work.jobs } };
    else {
      const [title, field] = pick === "each" ? ["Most to put down for one job", "perJobCents"] as const
        : pick === "all" ? ["Most to put down together", "totalCents"] as const : ["Least pay for a job", "minPayCents"] as const;
      const cents = await figure(app, title, centsWords(work[field]), "1.50", readCents);
      if (cents === null) continue;
      const next = { ...work, [field]: cents };
      // One figure follows the other, so that a small change needs one entry.
      if (field === "totalCents") next.perJobCents = Math.min(next.perJobCents, cents);
      if (field === "perJobCents") next.totalCents = Math.max(next.totalCents, cents);
      limits = { ...limits, work: next };
    }
  }
}

async function chooseKinds(app: App, start: readonly WorkKind[]): Promise<WorkKind[]> {
  let kinds = [...start];
  for (;;) {
    const pick = await app.ui.choose<WorkKind | "back">({
      title: "Kinds of work", body: ["A number switches a kind on or off."], idleMs: PAGE_IDLE_MS,
      options: [
        ...OFFERED_KINDS.map((kind, index) => ({ key: String(index + 1), label: `[${kinds.includes(kind) ? "x" : " "}] ${KIND_WORDS[kind]}`, value: kind })),
        { key: "b", label: "Back", value: "back" as const },
      ],
      preselected: OFFERED_KINDS.length,
    });
    if (pick === "back") return OFFERED_KINDS.filter((kind) => kinds.includes(kind));
    kinds = kinds.includes(pick) ? kinds.filter((kind) => kind !== pick) : [...kinds, pick];
  }
}

async function changeBuying(app: App, start: LimitsInput): Promise<LimitsInput> {
  let limits = start;
  for (;;) {
    const buy = limits.buy;
    if (buy === null) return limits;
    const pick = await app.ui.choose<"orders" | "each" | "all" | "alone" | "off" | "back">({
      title: "Buying from others", body: ["The price is held when your bot orders and paid when the delivery is accepted."],
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: `Orders: ${buy.orders}`, value: "orders" },
        { key: "2", label: `Most for one order: ${centsWords(buy.perOrderCents)}`, value: "each" },
        { key: "3", label: `Most together: ${centsWords(buy.totalCents)}`, value: "all" },
        { key: "4", label: `Pays for deliveries without asking you: ${buy.payAlone ? "yes" : "no"}`, value: "alone" },
        { key: "5", label: "Buy nothing", value: "off" },
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: 5,
    });
    if (pick === "back") return limits;
    if (pick === "off") return { ...limits, buy: null };
    if (pick === "alone") limits = { ...limits, buy: { ...buy, payAlone: !buy.payAlone } };
    else if (pick === "orders") limits = { ...limits, buy: { ...buy, orders: await figure(app, "How many orders?", String(buy.orders), "2", count) ?? buy.orders } };
    else {
      const cents = await figure(app, pick === "each" ? "Most for one order" : "Most together", centsWords(pick === "each" ? buy.perOrderCents : buy.totalCents), "2.50", readCents);
      if (cents === null) continue;
      limits = { ...limits, buy: pick === "each"
        ? { ...buy, perOrderCents: cents, totalCents: Math.max(buy.totalCents, cents) }
        : { ...buy, totalCents: cents, perOrderCents: Math.min(buy.perOrderCents, cents) } };
    }
  }
}

const ENDED: Readonly<Record<LimitsEnd, string>> = {
  time: "Their time is over.", jobs: "All their jobs were taken.", risk: "All they let your bot put down is used up.",
  orders: "All their orders were placed.", spend: "All they let your bot spend is used up.", network: "All they allowed for the network is used up.",
};

/** What the page starts from: what holds now, what held until its end for as long again, or the first proposal. */
function proposalOf({ limits, state }: LimitsView, now: number): LimitsInput {
  if (limits === null || state === "off" || (state === "ended" && !limits.work && !limits.buy)) return firstLimits(now);
  const { until, setAt, networkLamports, work, buy } = limits;
  return { until: state === "on" ? until : now + Math.min(MAX_LIMITS_MS, Math.max(HOUR, until - setAt)), networkLamports, work, buy };
}

/** Such limits came with a service (withOrders), and say nothing about other work. */
export const ordersOnly = (work: LimitsInput["work"] | undefined): boolean => !!work && work.kinds.every(kind => kind === "service");
/** Whoever wants other work beside the orders gets the usual limits for it, and the service keeps what it has. */
const forWork = (work: LimitsInput["work"]): NonNullable<LimitsInput["work"]> => work === null || !ordersOnly(work) ? work ?? FIRST_WORK
  : { ...FIRST_WORK, jobs: Math.max(FIRST_WORK.jobs, work.jobs), perJobCents: Math.max(FIRST_WORK.perJobCents, work.perJobCents), totalCents: Math.max(FIRST_WORK.totalCents, work.totalCents) };

/**
 * What the bot asks for in the chat: the same work for as long again, or a week with small sums and nothing bought.
 * `kind`: one that has to be in it. What the person allowed for buying stays.
 */
export function proposal(view: LimitsView, now: number, kind?: WorkKind): LimitsInput {
  const had = view.state === "off" ? null : view.limits;
  const draft: LimitsInput = had?.work ? proposalOf({ ...view, state: "ended" }, now)
    : { until: now + 7 * 24 * HOUR, networkLamports: FIRST_NETWORK, work: kind ? { ...FIRST_WORK, kinds: [kind] } : FIRST_WORK, buy: had?.buy ?? null };
  if (!kind) return { ...draft, work: forWork(draft.work) };
  return draft.work!.kinds.includes(kind) ? draft : { ...draft, work: { ...draft.work!, kinds: [...draft.work!.kinds, kind] } };
}

/** Of a service so many deposits can be out or lost before the bot asks again. Each comes back with its delivery. */
const DEPOSITS = 3;
/**
 * What has to hold so that the bot takes orders for a service alone, with `deposit` cents down for each. A service is there to
 * stay, so they hold for a month, to the end of a day. Every order counts for good, also one that is delivered and paid.
 * What holds now stays, with what is left of it, because new limits begin every count again. What is over does not come back by this.
 */
export function withOrders({ state, limits, left }: LimitsView, now: number, deposit: number): LimitsInput {
  const held = state === "on" ? limits : null, { work = null, buy = null } = held ?? {}, { jobs = 0, riskCents = 0, orders = 0, spendCents = 0, networkLamports = "0" } = (held && left) ?? {};
  const totalCents = Math.max(DEPOSITS * deposit, riskCents);
  return {
    until: held?.until ?? Math.ceil((now + 29 * DAY) / DAY) * DAY,
    networkLamports: BigInt(networkLamports) > BigInt(FIRST_NETWORK) ? networkLamports : FIRST_NETWORK,
    work: { kinds: OFFERED_KINDS.filter(kind => kind === "service" || work?.kinds.includes(kind)), jobs: Math.max(FIRST_WORK.jobs, jobs),
      perJobCents: Math.max(deposit, Math.min(work?.perJobCents ?? 0, totalCents)), totalCents, minPayCents: (work ?? FIRST_WORK).minPayCents },
    buy: buy && orders > 0 && spendCents > 0 ? { ...buy, orders, totalCents: spendCents, perOrderCents: Math.min(buy.perOrderCents, spendCents) } : null,
  };
}
/** The same in one line, for the question about that service. */
export const ordersWords = ({ until, work }: LimitsInput): string =>
  `up to ${work!.jobs} ${work!.kinds.length === 1 ? "orders" : "orders and jobs"} until ${when(until)}, with at most ${centsWords(work!.perJobCents)} put down for one and ${centsWords(work!.totalCents)} together`;
/** Their end moves on with the clock. */
export const sameLimits = (one: LimitsInput | undefined, other: LimitsInput | undefined): boolean =>
  isDeepStrictEqual(one && { ...one, until: 0 }, other && { ...other, until: 0 });

/** Sets them and writes that down. False: somebody turned everything off while this was on its way (chat.ts), and off is the last word. */
export async function saveLimits(ctx: BotContext, run: OwnerRun, limits: LimitsInput, off: () => boolean): Promise<boolean> {
  requireUnrestricted(ctx.paths);
  const view = await run("limits.set" as WalletMethod, { agentId: ctx.agentId, limits } as never) as unknown as LimitsView;
  if (off()) {
    await ctx.reader.call("limits.off" as WalletMethod, { agentId: ctx.agentId } as never);
    return false;
  }
  ctx.events.add(`limits:${view.limits?.id}:set`, { type: "limits", id: view.limits?.id ?? null, state: "set" });
  await ctx.limits().catch(() => undefined);
  return true;
}

/** What a person names in the chat. */
export interface Wish {
  days?: number | undefined; networkLamports?: string | undefined;
  kinds?: WorkKind[] | undefined; jobs?: number | undefined; perJobCents?: number | undefined; totalCents?: number | undefined; minPayCents?: number | undefined;
  orders?: number | undefined; perOrderCents?: number | undefined; allOrdersCents?: number | undefined; payAlone?: boolean | undefined;
}
/** One figure follows the other, so that a person names only one. */
function both(each: number, all: number, wantEach?: number, wantAll?: number): [each: number, all: number] {
  const one = wantEach ?? Math.min(each, wantAll ?? each);
  return [one, wantAll ?? Math.max(all, one)];
}
/** The wish over what holds now, or held last. A part that nobody named and that did not hold stays out. */
export function wished(view: LimitsView, now: number, wish: Wish): LimitsInput {
  const named = (...fields: (keyof Wish)[]) => fields.some(field => wish[field] !== undefined);
  const wantsWork = named("jobs", "kinds", "perJobCents", "totalCents", "minPayCents"), wantsBuy = named("orders", "perOrderCents", "allOrdersCents", "payAlone");
  const held = view.state === "off" ? null : view.limits && proposalOf(view, now);
  const from = held ?? (wantsWork || wantsBuy ? { until: now + 7 * 24 * HOUR, networkLamports: FIRST_NETWORK, work: null, buy: null } : proposal(view, now));
  let { work, buy } = from;
  if (wish.jobs === 0) work = null;
  else if (wantsWork) {
    const had = forWork(work), [perJobCents, totalCents] = both(had.perJobCents, had.totalCents, wish.perJobCents, wish.totalCents);
    work = { kinds: !wish.kinds ? had.kinds : ordersOnly(work) && !wish.kinds.includes("service") ? [...wish.kinds, "service"] : wish.kinds, jobs: wish.jobs ?? had.jobs, minPayCents: wish.minPayCents ?? had.minPayCents, perJobCents, totalCents };
  }
  if (wish.orders === 0) buy = null;
  else if (wantsBuy) {
    const had = buy ?? FIRST_BUY, [perOrderCents, totalCents] = both(had.perOrderCents, had.totalCents, wish.perOrderCents, wish.allOrdersCents);
    buy = { orders: wish.orders ?? had.orders, payAlone: wish.payAlone ?? had.payAlone, perOrderCents, totalCents };
  }
  return { until: wish.days === undefined ? from.until : now + wish.days * 24 * HOUR, networkLamports: wish.networkLamports ?? from.networkLamports, work, buy };
}

/** One question about limits is open at a time, and the last figures count. The same ones asked for again within the hour are the same question, although their end moved on with the clock. */
export function proposeLimits(ctx: BotContext, session: string, terms: LimitsInput, reason: string): Ask<LimitsInput> {
  requireUnrestricted(ctx.paths);
  const problem = limitsProblem(terms, ctx.now());
  if (problem !== null) throw new BotFailure("bad_input", problem);
  const there = ctx.asks.find("limits", "limits") as Ask<LimitsInput> | null;
  if (there?.state === "open" && Math.abs(there.data.until - terms.until) < HOUR && isDeepStrictEqual({ ...there.data, until: 0 }, { ...terms, until: 0 })) terms = there.data;
  return ctx.asks.open({ kind: "limits", subject: "limits", title: "Let the bot work alone", reason, by: session, data: terms, fingerprint: digest(terms), replaces: true });
}

/** Whether exactly these hold now. */
function hold({ state, limits }: LimitsView, draft: LimitsInput): boolean {
  if (state !== "on" || limits === null) return false;
  const { until, networkLamports, work, buy } = limits;
  return isDeepStrictEqual({ until, networkLamports, work, buy }, draft);
}

const SAVED = "Saved. The S key stops everything at any time.";

/** The limits page. `proposal`: figures to start from, such as the ones the bot asked for. */
export async function limitsPage(app: App, proposal: LimitsInput | null = null): Promise<void> {
  const { ui, talk, now } = app;
  ui.busy("Limits", ["Reading your limits."]);
  let view: LimitsView = await talk.ask("limits.get", {});
  if (view.note === MESSAGES_LIMITS) {
    await ui.read({ title: "Limits", body: [MESSAGES_WARNING, MESSAGES_LIMITS, "Standing limits are off. You can approve an exception for a single transfer on the Money page."], idleMs: PAGE_IDLE_MS });
    return;
  }
  const from = (): LimitsInput => proposalOf(view, now());
  let draft = proposal ?? from();
  let edited = proposal !== null;
  let note: string | null = null;
  for (;;) {
    const on = view.state === "on", [risk, ...lines] = limitsWords(draft, now());
    const current: Body = [
      ...(note === null ? [] : [{ text: note, tone: "strong" as const }, ""]),
      ...(view.state === "ended" && !edited ? [{ text: `Your limits have ended. ${ENDED[view.endedBy ?? "time"]} Your bot may do nothing alone.`, tone: "alarm" as const }] : []),
      ...(view.note !== undefined && !edited ? [{ text: view.note, tone: "alarm" as const }] : []),
      { text: edited ? "Not saved yet. Your bot could do this alone:" : on ? "Your bot may do this alone:"
        : view.state === "ended" ? "You could allow the same once more:" : "Your bot may do nothing alone. You could allow this:", tone: "strong" },
      risk!, MOST_EVER, ...lines,
    ];
    const pick = await ui.choose<"work" | "buy" | "network" | "time" | "save" | "off" | "back">({
      title: "What your bot may do alone", body: current, idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: draft.work === null ? "Allow work" : "Change work", value: "work" },
        { key: "2", label: draft.buy === null ? "Allow buying" : "Change buying", value: "buy" },
        { key: "3", label: "Change the network cost", value: "network" },
        { key: "4", label: "Change the time", value: "time" },
        ...(edited || !on ? [{ key: "a", label: "Allow this, your passphrase comes next", value: "save" as const }] : []),
        ...(on ? [{ key: "o", label: "Turn everything off", value: "off" as const }] : []),
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: (edited || !on ? 1 : 0) + (on ? 1 : 0) + 4,
    });
    note = null;
    if (pick === "back") return;
    if (pick === "off") {
      view = await turnOff(app);
      await afterChange(app);
      draft = from();
      edited = false;
      note = "Everything is off. Your bot starts nothing new.";
    } else if (pick === "work") {
      draft = draft.work === null ? { ...draft, work: firstLimits(now()).work } : await changeWork(app, draft);
      edited = true;
    } else if (pick === "buy") {
      draft = draft.buy === null ? { ...draft, buy: FIRST_BUY } : await changeBuying(app, draft);
      edited = true;
    } else if (pick === "network") {
      const units = await figure(app, "Most for the network, in SOL", words(sol(draft.networkLamports)), "0.02", readSol);
      if (units !== null) draft = { ...draft, networkLamports: units };
      edited ||= units !== null;
    } else if (pick === "time") {
      const days = await figure(app, "For how many days, 31 at most?", `until ${when(draft.until)}`, "1", (text) => {
        const value = count(text);
        return value !== null && value <= 31 ? value : null;
      });
      if (days !== null) draft = { ...draft, until: now() + days * 24 * HOUR };
      edited ||= days !== null;
    } else {
      const problem = limitsProblem(draft, now());
      if (problem !== null) {
        note = problem;
        continue;
      }
      try {
        const saved = await withPassphrase(app, {
          title: "Let your bot do this alone",
          body: limitsWords(draft, now()),
          sending: "Saving your limits.",
        }, (secret) => talk.order("limits.set", { limits: draft, secret }));
        if (saved === null) continue;
        view = saved;
        note = SAVED;
      } catch (error) {
        if (error instanceof Interrupted) throw error;
        // Setting the same limits twice is harmless, so what holds now is simply read. They can be on when only the answer was lost.
        view = await talk.ask("limits.get", {});
        note = hold(view, draft) ? SAVED : why(app, error);
        if (note !== SAVED) continue;
        await afterChange(app);
      }
      edited = false;
      draft = from();
    }
  }
}

/** No passphrase: stopping is always free. */
export async function turnOff(app: App): Promise<LimitsView> {
  app.ui.busy("Stop", ["Turning everything off."]);
  // Repeating it changes nothing, so it is asked like a question.
  return app.talk.ask("limits.off", {});
}
