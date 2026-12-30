/**
 * Moving money by hand: to the bot, back from it, and out of the wallet. The
 * wallet service quotes each move, the passphrase is typed under that quote,
 * and exactly that quote is sent, once. When the answer is lost, its outcome
 * is looked up under the quote's own number.
 */
import type { PaymentOutcome, TransferQuote, TransferRequest } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { Money, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure, type Amount } from "../contract.js";
import { MESSAGES_WARNING } from "../money-policy.js";
import { amountOf, refusedWords, sum, words } from "../money.js";
import { addresses } from "./address.js";
import { afterChange } from "./bar.js";
import { MOST_EVER, readSol } from "./limits.js";
import { Interrupted, type Body, type Line } from "./pages.js";
import { LostAnswer } from "./talk.js";
import { shortAddress, span } from "./text.js";
import { PAGE_IDLE_MS, why, withPassphrase, wrongPassphrase, type App } from "./yes.js";

type Kind = TransferRequest["kind"];
type Asset = Amount["asset"];

const TITLES: Readonly<Record<Kind, string>> = { fund: "Send money to your bot", reclaim: "Bring money back from your bot", withdraw: "Send money out" };
/** A quote that ends sooner is made again before the passphrase is asked for. */
const FRESH_MS = 60_000;
/** Between two looks at a payment the network has not confirmed yet, and how long a person waits for it at most. */
const LOOK_MS = 3_000;
const LOOKING_MS = 45_000;

/** Without a network only the USDC can be missing. The SOL is what was read last. */
const holds = (usdc: Money | null | undefined, sol: Money): string => `${usdc == null ? "USDC not known" : words(amountOf(usdc))} and ${words(amountOf(sol))}`;

/** "2.5" in one currency as the wallet service takes it, or null. */
function readUnits(text: string, asset: Asset): string | null {
  if (asset === "SOL") return readSol(text);
  const match = /^(\d{1,9})(?:[.,](\d{1,6}))?\s*(?:USDC)?$/i.exec(text.trim());
  const units = match ? BigInt(match[1]! + (match[2] ?? "").padEnd(6, "0")) : 0n;
  return units > 0n ? units.toString() : null;
}

function balances(view: WalletOverview, agentId: string): Line[] {
  const bot = view.agents.find((agent) => agent.id === agentId);
  const row = (name: string, usdc: Money | null | undefined, sol: Money, known: boolean): Line =>
    ({ text: `${name} ${known ? holds(usdc, sol) : "not read yet"}`, hang: 14, tone: "strong" });
  return [
    row("Your wallet:  ", view.main.usdcBalance, view.main.balance, view.main.balanceKnown),
    ...(bot ? [row("Bot's wallet: ", bot.usdcBalance, bot.balance, bot.balanceKnown)] : []),
    ...(view.offline ? [{ text: "The network does not answer now. These figures can be old." }] : []),
  ];
}

export async function purse(app: App): Promise<void> {
  const { ui, talk, config } = app;
  for (;;) {
    ui.busy("Money", ["Reading both wallets."]);
    const view = await talk.read("overview", { fresh: true });
    const pick = await ui.choose<Kind | "addresses" | "back">({
      title: "Money",
      body: [...balances(view, config.agentId), "", MOST_EVER],
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: TITLES.fund, value: "fund" },
        { key: "2", label: TITLES.reclaim, value: "reclaim" },
        { key: "3", label: TITLES.withdraw, value: "withdraw" },
        { key: "4", label: "Where to send money, after your passphrase", value: "addresses" },
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: 4,
    });
    if (pick === "back") return;
    if (pick === "addresses") {
      await addresses(app);
      continue;
    }
    await move(app, pick);
  }
}

/** From the owner's wallet to the bot's, from the page where the money is missing. */
export const fund = (app: App): Promise<void> => move(app, "fund");

/** Which currency, how much, to whom, then the quote. */
async function move(app: App, kind: Kind): Promise<void> {
  const { ui } = app;
  const asset = await ui.choose<Asset | "back">({
    title: TITLES[kind], body: ["Your bot needs USDC for deposits and orders, and a little SOL for the network."], idleMs: PAGE_IDLE_MS,
    options: [{ key: "1", label: "USDC", value: "USDC" }, { key: "2", label: "SOL", value: "SOL" }, { key: "b", label: "Back", value: "back" }],
    preselected: 2,
  });
  if (asset === "back") return;
  let to: string | null = null;
  let trouble: string | null = null;
  while (kind === "withdraw" && to === null) {
    const answer = await ui.field({
      title: TITLES[kind],
      body: [...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]),
        "The Solana address the money goes to. Paste it, then compare every letter.", "Money sent to a wrong address is gone."],
      label: "To", hidden: false, max: 60, idleMs: PAGE_IDLE_MS, paste: true, hint: (_length, note) => note ?? "",
    });
    if (answer === null) return;
    const text = answer.toString("latin1").trim();
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text) && text !== app.config.owner) to = text;
    else trouble = text === app.config.owner ? "That is your own wallet." : "That is not a Solana address.";
  }
  trouble = null;
  for (;;) {
    const answer = await ui.field({
      title: TITLES[kind],
      body: [...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]), `How much ${asset}? Example: ${asset === "USDC" ? "5.00" : "0.05"}`],
      label: asset, hidden: false, max: 24, idleMs: PAGE_IDLE_MS, hint: (_length, note) => note ?? "",
    });
    if (answer === null) return;
    const units = readUnits(answer.toString("latin1"), asset);
    if (units === null) {
      trouble = "Please type an amount like the one in the example.";
      continue;
    }
    const place = kind === "withdraw" ? { kind, to: to! } : { kind, agentId: app.config.agentId };
    const request = { ...place, ...(asset === "USDC" ? { asset, amount: { units } } : { asset, amount: { lamports: units } }) } as TransferRequest;
    trouble = await transfer(app, request);
    if (trouble === null) return;
  }
}

/** Whose wallet an address is, or the whole address when it is somebody else's. */
const nameOf = ({ owner, bot }: App["config"], address: string): string => address === owner ? "your wallet" : address === bot ? "the bot's wallet" : address;

/** What leaves which wallet at most. The network is paid from the owner's wallet for every move of USDC, also for one out of the bot's wallet. */
function leaving(app: Pick<App, "config">, quotes: readonly TransferQuote[]): string {
  const parts = quotes.flatMap((quote): { from: string; amounts: Amount[] }[] => quote.asset === "USDC"
    ? [{ from: quote.payer, amounts: [amountOf(quote.credit)] }, { from: quote.feePayer, amounts: [amountOf(quote.fee), amountOf(quote.rent)] }]
    : [{ from: quote.payer, amounts: [amountOf(quote.maximumDebit)] }]);
  return [...new Set(parts.map(({ from }) => from))].map((from) =>
    `${sum(parts.filter((part) => part.from === from).flatMap(({ amounts }) => amounts)).map(words).join(" and ")} from ${nameOf(app.config, from)}`).join(", and ");
}

const restricted = (quote: TransferQuote) => "messages" in quote && quote.messages === true;

/** Everything about one move, from the wallet service's own quote. */
export function transferLines(app: Pick<App, "config">, quote: TransferQuote): Line[] {
  const name = (address: string) => nameOf(app.config, address);
  const row = (label: string, value: string, tone: Line["tone"] = "plain"): Line => ({ text: `${label.padEnd(10)} ${value}`, hang: 11, tone });
  return [
    ...(restricted(quote) ? [{ text: MESSAGES_WARNING + " Approving here lifts the bot’s 24-hour limits for this transfer only.", tone: "alarm" as const }] : []),
    row("From", name(quote.payer)),
    // An address gets a row of its own, so that it stands in one piece also on an upright phone.
    ...(name(quote.recipient) === quote.recipient ? [row("To", "this address:"), { text: quote.recipient, tone: "strong" as const }] : [row("To", name(quote.recipient), "strong")]),
    row("Amount", words(amountOf(quote.credit)), "strong"),
    row("Network", `${words(amountOf(quote.fee))}${quote.asset === "USDC" && BigInt(quote.rent.lamports) > 0n ? `, and ${words(amountOf(quote.rent))} to open the USDC account there` : ""}`),
    row("At most", leaving(app, [quote])),
    row("Then left", `${words(amountOf(quote.retained))} in ${name(quote.payer)}`),
    ...(quote.asset !== "USDC" && quote.jobInHand ? [row("Of that", `${words(amountOf(quote.jobInHand))} for handing in the job in hand, or giving it back`)] : []),
  ];
}

const same = (a: TransferQuote, b: TransferQuote): boolean => {
  const terms = ({ id: _id, expiresAt: _expiresAt, ...rest }: TransferQuote) => JSON.stringify(rest);
  return terms(a) === terms(b);
};

/** Quote, passphrase, send, outcome. Null when it is over, or why the figures have to change. */
async function transfer(app: App, request: TransferRequest): Promise<string | null> {
  const { ui, talk, now } = app;
  const title = TITLES[request.kind];
  let shown: TransferQuote | null = null;
  let changed = false;
  for (;;) {
    ui.busy(title, ["Asking for the exact figures. Nothing is sent.", "", "This can take a minute."]);
    let quote: TransferQuote;
    try {
      quote = await talk.read("wallet.transferQuote", request);
    } catch (error) {
      const words = why(app, error);
      // The person's own wallet is short: only money from outside helps, or a smaller amount.
      if (error instanceof BotFailure && error.error === "low_money" && request.kind !== "reclaim") return `${words} The page Money shows where to send more, after your passphrase.`;
      // Another amount can help, or the same one a little later. Everything else is said where the amount is typed.
      if (!(error instanceof BotFailure) || !["offline", "busy", "starting", "unknown_outcome"].includes(error.error)) return words;
      const next = await ui.choose<"again" | "back">({
        title, body: [{ text: words, tone: "alarm" }, "", "Nothing was sent."], idleMs: PAGE_IDLE_MS,
        options: [{ key: "a", label: "Try again", value: "again" }, { key: "b", label: "Back", value: "back" }],
      });
      if (next === "back") return null;
      continue;
    }
    changed = shown !== null && !same(shown, quote);
    shown = quote;
    const pick = await ui.choose<"go" | "back" | "again">({
      title,
      body: () => [
        ...(changed ? [{ text: "These figures changed. Please look again.", tone: "alarm" as const }, ""] : []),
        ...transferLines(app, quote), "",
        `These figures hold for ${span(Math.max(0, quote.expiresAt - now()))}. Your passphrase comes next.`,
      ],
      idleMs: PAGE_IDLE_MS,
      options: [{ key: "n", label: "No, send nothing", value: "back" }, { key: "y", label: "Yes, go on to the passphrase", value: "go" }],
      needsAll: ["go"],
      expires: { at: quote.expiresAt - FRESH_MS, value: "again" },
    });
    if (pick === "back") return null;
    if (pick === "again") continue;
    const answer = await withPassphrase(app, {
      title,
      body: (): Body => [...transferLines(app, quote), "", { text: "Type your passphrase to send this once.", tone: "strong" }],
      sending: "Sending. Please wait for the network.",
    }, (secret) => sendOnce(app, secret, quote)).catch((error: unknown) => {
      if (error instanceof Interrupted) throw error;
      return { trouble: why(app, error) };
    });
    if (answer === null) return null;
    if (answer === "late") continue;
    // A refusal can come before or after the money left. Only the wallet service's own record tells, and it may have to start first.
    if (typeof answer === "object") {
      ui.busy(title, ["Looking up what became of it."]);
      if (await wasSent(app, quote.id).catch(() => "unknown") === null) return `${answer.trouble} Nothing was sent.`;
    }
    const { heading, sentence } = await outcomeOf(app, title, quote);
    await afterChange(app);
    await ui.read({ title: heading, body: [{ text: sentence, tone: "strong" }], idleMs: null });
    return null;
  }
}

/** Exactly this quote, once. "late": typing took so long that it ran out, and it was not sent. "lost": nobody said what became of it. */
async function sendOnce(app: App, secret: string, quote: TransferQuote): Promise<"sent" | "late" | "lost"> {
  if (quote.expiresAt <= app.now()) return "late";
  try {
    await app.talk.order("owner.run", { secret, method: "wallet.confirmTransfer", params: { id: quote.id }, ...(restricted(quote) && { liftMessagesLimit: true as const }) });
    return "sent";
  } catch (error) {
    if (error instanceof LostAnswer) return "lost";
    throw error;
  }
}

/** The question at the end of the bot's work: all of its money back into the owner's wallet, with one passphrase. */
export async function bringBack(app: App, before: Body): Promise<void> {
  const { ui, talk, config } = app;
  const title = "Bring the bot's money back?";
  let trouble: string | null = null;
  for (;;) {
    ui.busy(title, ["Reading what the bot's wallet holds."]);
    let quotes: TransferQuote[] = [];
    let holding = "";
    try {
      const bot = (await talk.read("overview", { fresh: true })).agents.find(({ id }) => id === config.agentId);
      const usdc = bot?.usdcBalance ? BigInt(amountOf(bot.usdcBalance).units) : 0n;
      const sol = bot === undefined ? 0n : BigInt(bot.balance.lamports);
      holding = [...(usdc > 0n ? [words(amountOf(bot!.usdcBalance!))] : []), ...(sol > 0n ? [words(amountOf(bot!.balance))] : [])].join(" and ");
      if (holding !== "") {
        quotes = [
          ...(usdc > 0n ? [await talk.read("wallet.transferQuote", { kind: "reclaim", agentId: config.agentId, asset: "USDC", amount: { units: usdc.toString() } })] : []),
          ...(sol > 0n ? [await talk.read("wallet.transferQuote", { kind: "reclaim", agentId: config.agentId, asset: "SOL", amount: "all" })] : []),
        ];
      }
    } catch (error) {
      trouble = why(app, error);
    }
    if (quotes.some(restricted)) {
      await ui.read({ title, body: [MESSAGES_WARNING, "Use Money to bring each currency back separately and review its fees."], idleMs: null });
      return;
    }
    const said: Body = [...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]), ...before];
    trouble = null;
    if (holding === "" && quotes.length === 0 && said.length === before.length) {
      await ui.read({ title: "The bot's wallet is empty", body: [...before, "There is no money to bring back."], idleMs: null });
      return;
    }
    const pick = await ui.choose<"yes" | "again" | "no">({
      title, body: [...said, ...(holding === "" ? [] : [`The bot's wallet holds ${holding}.`]), "In your wallet only your passphrase can use it."],
      idleMs: PAGE_IDLE_MS,
      options: [
        ...(quotes.length === 0 ? [{ key: "a", label: "Try again", value: "again" as const }] : [{ key: "y", label: "Yes, all of it, my passphrase comes next", value: "yes" as const }]),
        { key: "n", label: "No, leave it there", value: "no" },
      ],
      preselected: 1,
      ...(quotes.length > 0 && { expires: { at: Math.min(...quotes.map(({ expiresAt }) => expiresAt)) - FRESH_MS, value: "again" as const } }),
    });
    if (pick === "no") return;
    if (pick === "again") continue;
    const results: Line[] = [];
    let arrived = 0;
    const done = await withPassphrase(app, {
      title: "Bring the bot's money back",
      body: [
        ...quotes.map((quote, index): Line => ({ text: `${index + 1}. ${words(amountOf(quote.credit))} from the bot's wallet to your wallet`, hang: 3 })), "",
        { text: `Together at most ${leaving(app, quotes)}.`, tone: "strong" }, "Type your passphrase to send this once.",
      ],
      sending: "Sending. Please wait for the network.",
    }, async (secret) => {
      for (const quote of quotes) {
        const sent = await sendOnce(app, secret, quote).catch((error: unknown) => {
          // Before the first one the passphrase was checked, so a wrong one is asked for again.
          if (results.length === 0 && wrongPassphrase(error)) throw error;
          return { trouble: why(app, error) };
        });
        const { heading, sentence, ok } = sent === "late" ? { heading: "Not sent", sentence: "The figures ran out. Nothing was sent.", ok: false }
          : typeof sent === "object" && (await wasSent(app, quote.id).catch(() => "unknown")) === null ? { heading: "Not sent", sentence: `${sent.trouble} Nothing was sent.`, ok: false }
          : await outcomeOf(app, "Bring the bot's money back", quote);
        results.push({ text: `${words(amountOf(quote.credit))}: ${ok ? sentence : `${heading}. ${sentence}`}`, tone: "strong" });
        // The next one waits for this one. What is not on its way for sure is not followed by more.
        if (!ok) break;
        arrived += 1;
      }
      return true;
    }).catch((error: unknown) => {
      if (error instanceof Interrupted) throw error;
      results.push({ text: why(app, error), tone: "alarm" });
      return true;
    });
    if (done === null) continue;
    await ui.read({ title: arrived === quotes.length ? "Done" : "The money is not all back yet", body: results.flatMap((line, index) => index === 0 ? [line] : [{ text: "" }, line]), idleMs: null });
    return;
  }
}

/** What the wallet service knows about this quote's payment. Null: it was never sent. */
const wasSent = (app: App, id: string): Promise<PaymentOutcome | null> => app.talk.read("wallet.operationOutcome", { id });

/** What became of a payment that was handed over, once the network says so. */
async function outcomeOf(app: App, title: string, quote: TransferQuote): Promise<{ readonly heading: string; readonly sentence: string; readonly ok: boolean }> {
  const { ui } = app;
  const amount = words(amountOf(quote.credit));
  let outcome: PaymentOutcome | null | "unknown" = "unknown";
  for (const end = performance.now() + LOOKING_MS; ;) {
    ui.busy(title, [`${amount}: waiting for the network to confirm it.`]);
    outcome = await wasSent(app, quote.id).catch(() => "unknown" as const);
    if (outcome === null || (outcome !== "unknown" && outcome.state !== "pending") || performance.now() + LOOK_MS > end) break;
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
  const { owner, bot } = app.config;
  const [heading, sentence] = outcome === null
    ? ["Nothing was sent", "AgenC did not get your yes. The money is where it was. You can try again."]
    : outcome === "unknown" || outcome.state === "pending"
      ? ["Still on its way", "The network has not confirmed it yet. It is not sent a second time. Look at the balances in a few minutes."]
      : outcome.state === "confirmed"
        ? ["Sent", `${amount} went to ${quote.recipient === bot ? "the bot's wallet" : quote.recipient === owner ? "your wallet" : shortAddress(quote.recipient)}.`]
        : ["It did not go through", `${refusedWords(outcome)} You can try again.`];
  return { heading: heading!, sentence: sentence!, ok: outcome !== null && outcome !== "unknown" && outcome.state === "confirmed" };
}
