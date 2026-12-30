/**
 * What waits for the owner, one by one. A no goes out at once and needs no
 * passphrase. What it leads to is said right there, with the other ways out:
 * a delivery that is not paid now is still paid by itself later. A yes is only
 * a mark, until the passphrase is typed under the whole list of marks. Each
 * yes sends exactly the quote that was shown: one that ran out or changed goes
 * back to the owner's eyes first.
 *
 * One delivery is one question, and the last wish counts. When the bot asks
 * for something else about it while the owner reads or types, the page ends,
 * nothing typed counts, and the new question stands there from its first line.
 */
import { BotFailure, type Amount, type Ask, type BotStatus, type Quote } from "../contract.js";
import { sumWords, words } from "../money.js";
import { when } from "../words.js";
import { PageOver, ReadAgain, type Body, type Line, type Ui } from "./pages.js";
import { fund } from "./purse.js";
import { LostAnswer } from "./talk.js";
import { letters, paragraphs, span, unshown } from "./text.js";
import { PAGE_IDLE_MS, why, withPassphrase, WRONG, wrongPassphrase, type App } from "./yes.js";

interface Mark { readonly ask: Ask; readonly quote: Quote }
/** Why an ask is shown once more, or in the place of another one. */
type Again = "changed" | "resized" | "replaced" | "refused" | null;

/** Requests about one delivery. Their subject names it. */
const ABOUT_DELIVERY: ReadonlySet<Ask["kind"]> = new Set(["pay", "changes", "turn_down"]);
/** What the marketplace does with the money when nobody decides. */
const BY_ITSELF = /paid by itself/i;

/** The newest open question about the same delivery, or null when this one still is it. */
function newer(asks: readonly Ask[], ask: Ask): Ask | null {
  if (!ABOUT_DELIVERY.has(ask.kind)) return null;
  const last = asks.filter((other) => other.state === "open" && other.subject === ask.subject && ABOUT_DELIVERY.has(other.kind))
    .reduce<Ask | null>((best, other) => best === null || other.openedAt >= best.openedAt ? other : best, null);
  return last === null || last.id === ask.id || last.openedAt < ask.openedAt ? null : last;
}

/** What waits for an answer: one question for each delivery, also when an older version left two. */
export const waiting = (asks: readonly Ask[]): Ask[] => asks.filter((ask) => ask.state === "open" && newer(asks, ask) === null);

/** Orders that were sent. One that still waits for its yes is a request, and nothing of it is under way. */
export function sentOrders(orders: BotStatus["orders"], asks: readonly Ask[]): BotStatus["orders"] {
  const asked = new Set(asks.filter(({ state, kind }) => state === "open" && (kind === "hire" || kind === "post")).map(({ subject }) => subject));
  return orders.filter(({ order }) => !asked.has(order));
}

/** How often the questions are looked at while the owner reads or types. */
const WATCH_MS = 1_500;
/** Notices when the question on the screen was replaced. */
interface Watch {
  /** Whether another question took the place of this one. */
  replaced(ask: Ask): boolean;
  stop(): void;
}
function watch(app: App): Watch {
  const talk = app.talk.apart();
  let asks: readonly Ask[] = [];
  let looking = false;
  const timer = setInterval(() => {
    if (looking) return;
    looking = true;
    void talk.ask("asks.list", {}).then((now) => { asks = now.asks; }, () => undefined).finally(() => { looking = false; });
  }, WATCH_MS);
  return {
    replaced: (ask) => asks.find(({ id }) => id === ask.id)?.state === "replaced" || newer(asks, ask) !== null,
    stop: () => {
      clearInterval(timer);
      talk.close();
    },
  };
}
/** What stands in its place now, or null: nothing any more. */
const inPlaceOf = async (app: App, ask: Ask): Promise<Ask | null> => newer((await app.talk.ask("asks.list", {})).asks, ask);

/** A mark whose quote runs out sooner is quoted again before the passphrase is asked for. */
const FRESH_MS = 90_000;
const LABEL = 14;
/** The longest line the owner types to somebody else. */
const MAX_WORDS = 300;
/** Ways out after a no that have a digit of their own, with "Decide later" as the last one. */
const MAX_WAYS = 7;

const PAYERS: Readonly<Record<Quote["paidBy"], string>> = {
  bot: "the bot's wallet", owner: "your wallet", nobody: "nobody",
};

/** Requests whose text somebody else wrote. A quote that says it itself (`textBy`) comes first. */
const THEIR_TEXT: ReadonlySet<Ask["kind"]> = new Set(["claim", "pay", "changes", "turn_down"]);
const byBot = (ask: Ask, quote: Quote): boolean => quote.textBy === undefined ? !THEIR_TEXT.has(ask.kind) : quote.textBy === "bot";

/** Lines that move by themselves: times that run, and balances that another yes has just changed. Every other line counts. */
const MOVING: ReadonlySet<string> = new Set(["Bot's wallet", "In the bot's wallet now", "Then left", "Deliver by", "Without a decision", "At a no", "Its record", "Valid for"]);

/** Everything a person decides on. A line that is not known to move by itself and differs is another decision. */
export function sameTerms(a: Quote, b: Quote): boolean {
  const terms = ({ fingerprint, heading, lines, text, total, costs, paidBy, warning }: Quote) =>
    JSON.stringify([fingerprint, heading, lines.map(({ label, value }) => MOVING.has(label) ? [label] : [label, value]), text ?? null, total, costs, paidBy, warning ?? null]);
  return terms(a) === terms(b);
}

/** What a yes does with the money, for a page about a delivery. The title alone is read over too easily. */
function firstLine(ask: Ask, quote: Quote): Line[] {
  if (ask.kind === "changes") return [{ text: "Yes sends it back. Nothing is paid now.", tone: "strong" }];
  if (ask.kind === "turn_down") return [{ text: "Yes turns it down. Nothing is paid now.", tone: "strong" }];
  if (ask.kind !== "pay" || quote.costs.length === 0) return [];
  const price = quote.costs.find(({ asset }) => asset === "USDC") ?? quote.costs[0]!;
  const to = quote.lines.find(({ label }) => label.trim().toLowerCase() === "to")?.value ?? "whoever delivered this";
  return [{ text: `Yes pays ${words(price)} to ${letters(to, 80)}.`, tone: "strong" }];
}

const AGAIN: Readonly<Record<NonNullable<Again>, string>> = {
  replaced: "The question has changed.",
  changed: "This changed. Nothing was sent. Please look again.",
  refused: "This was not sent. Please look again.",
  resized: "The window changed its size. Nothing was sent. Please read this again from its first part.",
};

/** What the owner cannot read must not pass for what stands here. */
const UNSHOWN: Body = ["", { text: "This window shows English letters only. A question mark can stand for another sign.", tone: "strong" }];

export function quoteBody(ask: Ask, quote: Quote, again: Again, now: number): Body {
  // Never cut: words that everybody will read can be long, and a yes counts for all of them.
  const labelled = (name: string, value: string, tone: Line["tone"] = "plain"): Line => {
    const label = letters(name, 40);
    // Keep a public address together even on a 46-column display with 44 usable columns.
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return { text: `${label} ${value}`, tone };
    return { text: `${label.length > LABEL ? `${label}:` : label.padEnd(LABEL)} ${letters(value, Infinity)}`, tone, hang: LABEL + 1 };
  };
  return [
    ...(again === null ? [] : [{ text: AGAIN[again], tone: "alarm" as const }, ""]),
    ...firstLine(ask, quote),
    ...quote.lines.map(({ label, value }) => labelled(label, value)),
    // Said on every page about a delivery, whatever the owner is asked.
    ...(!ABOUT_DELIVERY.has(ask.kind) || quote.lines.some(({ value }) => BY_ITSELF.test(value)) ? [] : [labelled("Undecided", `it is paid by itself on ${when(ask.until)}`)]),
    labelled("Total", quote.total, "strong"),
    ...(quote.paidBy === "nobody" ? [] : [labelled("Paid by", PAYERS[quote.paidBy])]),
    ...(quote.costs.length > 0 ? [labelled("At most", `${sumWords(quote.costs)} can leave that wallet.`)] : []),
    ...(quote.warning ? [{ text: letters(quote.warning, 600), tone: "strong" as const }] : []),
    labelled("Valid for", quote.expiresAt > now ? span(quote.expiresAt - now) : "a moment"),
    ...(ask.reason.trim() === "" ? [] : ["", { text: `The bot says: ${letters(ask.reason, 600)}`, hang: 2 }]),
    ...([quote.heading, quote.text ?? "", ...quote.lines.map(({ value }) => value)].some(unshown) ? UNSHOWN : []),
    ...(quote.text === undefined || quote.text.trim() === "" ? [] : [
      "", { text: byBot(ask, quote) ? "Written by your bot. Everybody will be able to read it:" : "Written by somebody on the marketplace:", tone: "strong" as const },
      ...paragraphs(quote.text).map((text): Line => ({ text, lead: "| " })),
    ]),
  ];
}

/** One line for a mark: what, for whom, how much, and from which wallet when the marks are paid from different ones. */
function markLine(index: number, { quote }: Mark, payers: boolean): Line {
  const to = quote.lines.find(({ label }) => /^(to|for|buyer|seller|provider|worker)$/i.test(label.trim()));
  const from = payers ? quote.paidBy === "nobody" ? ", nobody pays" : `, from ${PAYERS[quote.paidBy]}` : "";
  return { text: `${index + 1}. ${letters(quote.heading, 90)}${to ? `, ${to.label.toLowerCase()} ${letters(to.value, 60)}` : ""}: ${letters(quote.total, 80)}${from}`, hang: 3 };
}

/** The marks again, each in a line, and what they cost together, per wallet and currency. */
export function yesBody(marks: readonly Mark[]): Body {
  const together = (["bot", "owner"] as const).flatMap((payer): Line[] => {
    const costs = marks.filter(({ quote }) => quote.paidBy === payer).flatMap(({ quote }): readonly Amount[] => quote.costs);
    return costs.length === 0 ? [] : [{ text: `Together at most ${sumWords(costs)} from ${PAYERS[payer]}.`, tone: "strong" }];
  });
  const payers = new Set(marks.map(({ quote }) => quote.paidBy)).size > 1;
  return [...marks.map((mark, index) => markLine(index, mark, payers)), "", ...together,
    `Type your passphrase to say yes${marks.length > 1 ? ` to all ${marks.length}` : ""}. Nothing is sent without it.`];
}

const yesTitle = (count: number): string => count === 1 ? "Your yes" : `Your yes to ${count} things`;
/** Room for all of them above the passphrase, with a line about a wrong try as well. */
const roomFor = (ui: Ui, marks: readonly Mark[]): boolean => ui.fits(yesTitle(marks.length), [WRONG, "", ...yesBody(marks)]);

/** No, Later and Mark yes. */
const CHOICES = 3;
/** Which of how many it is. A request that comes right after a no stands alone. */
const titleOf = (place: string | null, heading: string): string => `${place === null ? "" : `${place}: `}${letters(heading, 90)}`;

/** `ask`: the one that was answered. Another can have taken the first one's place meanwhile. */
type Shown = { readonly ask: Ask } & ({ readonly kind: "yes" | "no"; readonly quote: Quote | null } | { readonly kind: "later" | "over" });

/** Show one ask until it is answered. A quote that runs out while it is read is made again on the page. */
async function show(app: App, first: Ask, place: string | null, before: Again, eye: Watch): Promise<Shown> {
  const { ui, talk, now } = app;
  let ask = first;
  let again = before;
  let last: Quote | null = null;
  let read = before !== null;
  const goOnWith = (next: Ask): void => {
    ask = next;
    // Somebody who never saw the first one does not have to hear of it.
    again = read ? "replaced" : null;
    last = null;
  };
  /** Goes on with the question that took this one's place. False: there is none. */
  const replaced = async (): Promise<boolean> => {
    const next = await inPlaceOf(app, ask);
    if (next !== null) goOnWith(next);
    return next !== null;
  };
  for (;;) {
    ui.busy(titleOf(place, ask.title), ["Asking the marketplace for the exact figures.", "", "This can take a minute."]);
    let answer: Awaited<ReturnType<typeof talk.ask<"asks.quote">>>;
    try {
      answer = await talk.ask("asks.quote", { id: ask.id });
    } catch (error) {
      // Too little money, or no network: the owner can still say no.
      const poor = error instanceof BotFailure && error.error === "low_money";
      read = true;
      const pick = await ui.choose<"later" | "again" | "no" | "money" | "replaced">({
        title: titleOf(place, ask.title), body: [{ text: why(app, error), tone: "alarm" }, "", "There are no exact figures now, so there is no yes."],
        idleMs: PAGE_IDLE_MS,
        options: [{ key: "l", label: "Later", value: "later" }, ...(poor ? [{ key: "m", label: "Send money to your bot first", value: "money" as const }] : []),
          { key: "a", label: "Try again", value: "again" }, { key: "n", label: "No", value: "no" }],
        over: () => eye.replaced(ask),
      }).catch(pageOver);
      if (pick === "replaced") await replaced();
      if (pick === "money") await fund(app);
      if (pick === "money" || pick === "again" || pick === "replaced") continue;
      return pick === "no" ? { kind: "no", ask, quote: last } : { kind: pick, ask };
    }
    const { quote } = answer;
    if (quote === null) {
      if (answer.ask.state === "replaced" && await replaced()) continue;
      await ui.read({
        title: "This is over", body: [letters(ask.title, 200), "", ...ended(answer.ask, "It no longer waits for you. Nothing was sent.", 600)],
        idleMs: PAGE_IDLE_MS,
      });
      return { kind: "over", ask };
    }
    // The background part answers with the question that stands in this one's place by now.
    if (answer.ask.id !== ask.id) goOnWith(answer.ask);
    else if (answer.changed || (last !== null && !sameTerms(last, quote))) again = "changed";
    last = quote;
    read = true;
    const pick: "no" | "later" | "yes" | "again" | "replaced" = await ui.choose<"no" | "later" | "yes" | "again" | "replaced">({
      title: titleOf(place, quote.heading),
      body: () => quoteBody(ask, quote, again, now()),
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "n", label: "No", value: "no" },
        { key: "l", label: "Later", value: "later" },
        { key: "y", label: `${place === null ? "Yes" : "Mark yes"}, your passphrase comes next`, value: "yes" },
      ],
      preselected: 0,
      needsAll: ["yes"],
      expires: { at: quote.expiresAt, value: "again" },
      over: () => eye.replaced(ask),
    }).catch(pageOver);
    // Without another question in its place the next look says how this one ended.
    if (pick === "replaced") await replaced();
    if (pick === "yes" || pick === "no") return { kind: pick, ask, quote };
    if (pick === "later") return { kind: pick, ask };
  }
}
function pageOver(error: unknown): "replaced" {
  if (error instanceof PageOver) return "replaced";
  throw error;
}

/** Declined, and it still goes on by itself: the owner can choose another way out until then. */
export function undecided(asks: readonly Ask[], now: number): Ask[] {
  // While another question about the same delivery waits, that one names the time.
  const left = asks.filter((ask) => ask.state === "declined" && (ask.instead?.length ?? 0) > 0 && ask.until > now && newer(asks, ask) === null);
  // Several no's to one delivery are one thing that is not decided: the last of them stands for it.
  return left.filter((ask, index) => !left.some((other, at) => other.subject === ask.subject && (other.openedAt > ask.openedAt || (other.openedAt === ask.openedAt && at > index))));
}
/** Such a one in a line of the first page. */
export const byItself = (ask: Ask): string => `${letters(ask.title, 60)}: paid by itself on ${when(ask.until)}`;

/** One line of the owner's own words, public with the yes that follows. Null when the person goes back. */
async function ownWords(app: App, title: string, question: string, given: string, trouble: string | null): Promise<string | null> {
  const answer = await app.ui.field({
    title, body: [...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]), question],
    label: "Your words", hidden: false, paste: true, given, max: MAX_WORDS, idleMs: PAGE_IDLE_MS,
    hint: (length, note) => note ?? (length === 0 ? "One line, in English letters." : `${length} of ${MAX_WORDS} letters.`),
  });
  if (answer === null) return null;
  const text = answer.toString("latin1").trim();
  answer.fill(0);
  return text;
}

/**
 * What a no leads to, in the words of the part that asked, and the other ways
 * out it offers. Answers the request that the owner chose, or null: later.
 */
async function afterNo(app: App, ask: Ask): Promise<Ask | null> {
  const { ui, talk, now } = app;
  const ways = ask.until > now() ? (ask.instead ?? []).slice(0, MAX_WAYS) : [];
  const outcome: Body = [letters(ask.title, 200), "", ...ended(ask, "Nothing was sent.", 600)];
  if (ways.length === 0) {
    await ui.read({ title: ask.state === "declined" ? "You said no" : "This is over", body: outcome, idleMs: PAGE_IDLE_MS });
    return null;
  }
  let trouble: string | null = null;
  for (;;) {
    const said: string | null = trouble;
    const pick: number = await ui.choose<number>({
      title: "You said no",
      body: [...(said === null ? [] : [{ text: said, tone: "alarm" as const }, ""]), ...outcome],
      idleMs: PAGE_IDLE_MS,
      options: [...ways.map((way, index) => ({ key: String(index + 1), label: letters(way.label, 80), value: index })),
        { key: String(ways.length + 1), label: "Decide later", value: -1 }],
      preselected: ways.length,
    });
    if (pick === -1) return null;
    const way = ways[pick]!;
    let words = "";
    trouble = null;
    for (;;) {
      if (way.question !== undefined) {
        const line = await ownWords(app, letters(way.label, 80), letters(way.question, 300), words, trouble);
        if (line === null) break;
        words = line;
      }
      ui.busy(letters(way.label, 80), ["Making the new request. Nothing is sent yet."]);
      try {
        // It opens a request and sends nothing, so it may be asked again after a lost answer.
        return await talk.ask("asks.instead", { id: ask.id, choice: way.choice, words });
      } catch (error) {
        trouble = why(app, error);
        // Words that do not do can be changed. Anything else stands above the ways out.
        if (way.question === undefined || !(error instanceof BotFailure) || error.error !== "bad_input") break;
      }
    }
  }
}

/** Say no, show what that leads to, and go on with what the owner chose in its place, down to its passphrase. `last`: nothing else waits after it. */
async function sayNo(app: App, ask: Ask, quote: Quote | null, eye: Watch, last: boolean): Promise<void> {
  const { ui, talk } = app;
  ui.busy("No", ["Saying no. Nothing is sent."]);
  // A no sends nothing and counts once, so it is said again when its answer is lost.
  const { ask: declined } = await talk.ask("asks.decline", { id: ask.id });
  // The bot asked for something else in the moment of the no. It was no answer to that.
  const other = declined.state === "replaced" ? await inPlaceOf(app, ask) : null;
  if (other !== null) return decideNow(app, other, eye, last, "replaced");
  const next = await afterNo(app, { ...declined, ...(declined.instead === undefined && quote?.instead && { instead: quote.instead }) });
  if (next !== null) await decideNow(app, next, eye, last);
}

/** One request with its quote and its passphrase at once, without the list. */
async function decideNow(app: App, first: Ask, eye: Watch, last: boolean, before: Again = null): Promise<void> {
  let ask = first;
  let again = before;
  for (;;) {
    const shown = await show(app, ask, null, again, eye);
    if (shown.kind === "no") return sayNo(app, shown.ask, shown.quote, eye, last);
    if (shown.kind !== "yes") return;
    const { again: rest, kept } = await send(app, [{ ask: shown.ask, quote: shown.quote! }], last, eye);
    if (rest.length === 0 && kept.length === 0) return;
    ask = rest[0]?.ask ?? shown.ask;
    again = rest[0]?.again ?? "changed";
  }
}

/** How it ended, and in a row of its own what the person does next: an outcome can end with a long link. It is cut when it is too long, the next step never. */
const ended = ({ outcome, next }: Ask, none: string, most: number): Line[] => [letters(outcome ?? none, most), next].filter((text) => text !== undefined).map((text) => ({ text, tone: "strong" }));

/** What became of a yes: it went through, it did not, nothing of it was sent, or nobody knows yet. */
type How = "done" | "failed" | "unsent" | "open";
interface Result { readonly name: string; readonly how: How; readonly outcome: readonly Line[] }

/**
 * What became of a yes whose answer is not here. It is looked up, never sent again. Null: nobody knows yet. An open one never
 * arrived, because a yes is written down before anything is sent.
 */
async function lookUp(app: App, ask: Ask): Promise<Ask | null> {
  let now: Ask | undefined;
  for (let look = 0; look < 5; look += 1) {
    try {
      now = (await app.talk.ask("asks.list", {})).asks.find((other) => other.id === ask.id);
    } catch {
      return null;
    }
    if (now && now.state !== "open" && now.state !== "approved" && now.state !== "unknown") return now;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return now?.state === "open" ? now : null;
}

/** The heading over what became of them. Nothing is called done that is not. */
function headingOf(results: readonly Result[]): string {
  const all = (...hows: How[]): boolean => results.every(({ how }) => hows.includes(how));
  if (all("done")) return "Done";
  if (all("unsent")) return "Not sent";
  if (all("open")) return "Not known yet";
  if (all("failed", "unsent")) return "It did not go through";
  return all("done", "open") ? "Not all of them are known yet" : "Not all of them went through";
}

interface Next { readonly ask: Ask; readonly again: Again }
/** What has to be looked at again, and which marks still stand without having been sent. */
interface Sent { readonly again: readonly Next[]; readonly kept: readonly Mark[] }

/**
 * Send the marks with one passphrase. What changed meanwhile comes back, and
 * nothing of it was sent. `last`: nothing else waits after them.
 */
async function send(app: App, marked: readonly Mark[], last: boolean, eye: Watch): Promise<Sent> {
  const { ui, talk, now } = app;
  const marks: Mark[] = [];
  const again: Next[] = [];
  ui.busy("Your yes", ["Looking at each of them once more."]);
  const { asks } = await talk.ask("asks.list", {});
  for (const mark of marked) {
    // The bot asks for something else about the same delivery by now.
    const next = newer(asks, mark.ask);
    if (next !== null) {
      again.push({ ask: next, again: "replaced" });
      continue;
    }
    if (mark.quote.expiresAt - now() > FRESH_MS) {
      marks.push(mark);
      continue;
    }
    const { quote } = await talk.ask("asks.quote", { id: mark.ask.id });
    if (quote !== null && sameTerms(quote, mark.quote)) marks.push({ ask: mark.ask, quote });
    else again.push({ ask: mark.ask, again: "changed" });
  }
  if (marks.length === 0) return { again, kept: [] };
  /** With what the part that asked says about each, and about what comes next. */
  const results: Result[] = [];
  const strong = (text: string): Line[] => [{ text, tone: "strong" }];
  const settled = (name: string, ask: Ask, end: Ask | null): void => {
    if (end === null) results.push({ name, how: "open", outcome: strong("Sent, but the answer is not here yet. AgenC looks it up by itself. It is not sent a second time.") });
    else if (end.state !== "open") results.push({ name, how: end.state === "done" ? "done" : "failed", outcome: ended(end, end.state === "done" ? "Done." : end.state, 400) });
    else {
      results.push({ name, how: "unsent", outcome: strong("Your yes did not arrive. Nothing was sent.") });
      again.push({ ask, again: "refused" });
    }
  };
  /** In a window of this size it has more than one part. */
  const long = ({ ask, quote }: Mark) => !ui.fits(titleOf(null, quote.heading), quoteBody(ask, quote, null, now()), CHOICES);
  const said = await withPassphrase(app, {
    title: yesTitle(marks.length), body: yesBody(marks), sending: "Sending your yes.",
    stays: () => !marks.some(long), over: () => marks.some(({ ask }) => eye.replaced(ask)),
  }, async (secret) => {
    for (const [index, mark] of marks.entries()) {
      const name = `${marks.length === 1 ? "" : `${index + 1}. `}${letters(mark.quote.heading, 90)}`;
      ui.busy("Your yes", [...results.map(({ name: done }) => `${done}: answered.`), `Sending number ${index + 1} of ${marks.length}. Please wait for the answer.`]);
      try {
        // Exactly the quote that was shown. The wallet service refuses it when it ran out.
        const say = (quoteId: string) => talk.order("asks.approve", { id: mark.ask.id, quoteId, secret, ...(mark.quote.question && { question: mark.quote.question }) });
        let answer = await say(mark.quote.quoteId);
        // The yes before this one can void a quote without changing what it says. Nothing was sent, so the same yes goes to the fresh one, once.
        if (answer.changed && answer.quote !== null && answer.ask.id === mark.ask.id && sameTerms(answer.quote, mark.quote)) answer = await say(answer.quote.quoteId);
        if (answer.changed) again.push(answer.ask.id === mark.ask.id ? { ask: mark.ask, again: "changed" } : { ask: answer.ask, again: "replaced" });
        else if (answer.ask.state === "replaced") {
          const next = await inPlaceOf(app, mark.ask);
          if (next !== null) again.push({ ask: next, again: "replaced" });
        }
        // The wallet service went away in the middle. It comes back and knows.
        else settled(name, mark.ask, answer.ask.state === "unknown" ? await lookUp(app, mark.ask) : answer.ask);
      } catch (error) {
        // The page asks for the passphrase again. Nothing went out before the first one was checked.
        if (index === 0 && wrongPassphrase(error)) throw error;
        if (error instanceof LostAnswer) settled(name, mark.ask, await lookUp(app, mark.ask));
        else {
          // The request still waits. Its page comes next and offers what helps, such as money for the bot.
          results.push({ name, how: "unsent", outcome: strong(why(app, error)) });
          again.push({ ask: mark.ask, again: "refused" });
        }
      }
    }
    return true;
  }).catch((error: unknown) => {
    if (error instanceof ReadAgain) return "read again" as const;
    return pageOver(error);
  });
  if (said === "replaced") {
    // Nothing went out. The other marks stand, the new question is shown from its first line.
    const { asks: now } = await talk.ask("asks.list", {});
    const isNew = ({ ask }: Mark) => newer(now, ask) !== null || now.find(({ id }) => id === ask.id)?.state === "replaced";
    return { kept: marks.filter((mark) => !isNew(mark)), again: [...marks.filter(isNew).flatMap(({ ask }): Next[] => {
      const next = newer(now, ask);
      return next === null ? [] : [{ ask: next, again: "replaced" }];
    }), ...again] };
  }
  if (said === "read again") return { again: [...marks.filter(long).map(({ ask }): Next => ({ ask, again: "resized" })), ...again], kept: marks.filter((mark) => !long(mark)) };
  if (said === null) return { again: [], kept: [] };
  if (results.length > 0) {
    await ui.read({
      title: headingOf(results),
      body: [
        // The part that asked knows what comes next. Its sentence is the strongest line, and the last one.
        ...results.flatMap(({ name, outcome }, index): Line[] => [...(index === 0 ? [] : [{ text: "" }]), { text: name, hang: results.length === 1 ? 0 : 3 }, ...outcome]),
        ...(again.length > 0 ? ["", marks.length === 1 ? "You see it again next." : again.length === 1 ? "One was not sent. You see it next." : `${again.length} were not sent. You see them next.`] : last ? ["", results.every(({ how }) => how === "done") ? "Then close this window." : "You can close this window."] : []),
      ],
      idleMs: null,
    });
  }
  return { again, kept: [] };
}

/** Go through everything that waits. Returns when nothing is left to look at. */
export async function decisions(app: App): Promise<void> {
  const eye = watch(app);
  try {
    await goThrough(app, eye);
  } finally {
    eye.stop();
  }
}

async function goThrough(app: App, eye: Watch): Promise<void> {
  const { ui, talk, now } = app;
  const { asks } = await talk.ask("asks.list", {});
  let queue: Next[] = waiting(asks).map((ask) => ({ ask, again: null }));
  const left = undecided(asks, now());
  if (queue.length === 0 && left.length === 0) {
    await ui.read({ title: "Nothing waits for you", body: ["Your bot asks here when something is outside your limits."], idleMs: PAGE_IDLE_MS });
    return;
  }
  const total = queue.length;
  let number = 0;
  let marks: Mark[] = [];
  while (queue.length > 0 || marks.length > 0) {
    const next = queue.shift();
    if (next) {
      if (next.again === null) number += 1;
      const shown = await show(app, next.ask, `${number} of ${total}`, next.again, eye);
      // Another question can stand in the place of a later one by now.
      queue = queue.filter(({ ask }) => ask.id !== shown.ask.id);
      if (shown.kind === "no") await sayNo(app, shown.ask, shown.quote, eye, queue.length === 0 && marks.length === 0 && left.length === 0);
      if (shown.kind !== "yes") {
        if (queue.length > 0) continue;
      } else {
        const mark = { ask: shown.ask, quote: shown.quote! };
        while (marks.length > 0 && (mark.quote.messages || !roomFor(ui, [...marks, mark]))) {
          // The list above the passphrase must stay whole. The rest gets a list of its own.
          const { again, kept } = await send(app, marks, false, eye);
          queue = [...again, ...queue];
          marks = [...kept];
        }
        marks.push(mark);
        if (queue.length > 0 && !mark.quote.messages) continue;
      }
    }
    if (marks.length === 0) continue;
    const { again, kept } = await send(app, marks, left.length === 0, eye);
    marks = [...kept];
    queue = [...again, ...queue];
  }
  // A no from an earlier time that still has other ways out.
  for (const [index, { id }] of left.entries()) {
    // The bot may have asked something new about it while the others were answered.
    const ask = undecided((await talk.ask("asks.list", {})).asks, now()).find((other) => other.id === id);
    if (!ask) continue;
    const next = await afterNo(app, ask);
    if (next !== null) await decideNow(app, next, eye, index === left.length - 1);
  }
}
