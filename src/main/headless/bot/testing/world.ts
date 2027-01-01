/**
 * A whole marketplace for tests: one local chain in its own process and as many wallets as a test needs, each in a
 * process of its own, all with the genuine wallet service code. Wallets can be killed, cut off, kept waiting and put to
 * sleep. Nothing here touches a network, and all money is invented.
 *
 *   const world = await startWorld();
 *   const buyer = await world.party("buyer", { sol: 2, usdc: 50 });
 *   const home = await world.enrolledHome({ sol: 1, usdc: 5 });
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { USDC_MINT, parseUsdc } from "../../../../vendor/agenc-wallet/format.js";
import type { MethodParams, WalletEvent } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ReviewAction } from "../../../../vendor/agenc-wallet/reviews.js";
import { DEFAULT_SELLER_TERMS } from "../../../../vendor/agenc-wallet/seller-terms.js";
import type { SignedTaskReview } from "../../../../vendor/agenc-wallet/task-review.js";
import { connectWallet, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { AgentView, ApprovalView, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { startLine } from "../background/service.js";
import { openService, type OpenWallet, type ServiceCommand, type WalletLink } from "../background/wallet.js";
import type { BotConfig, BotPaths, Finality, GuardMethod, GuardMethods, LimitsInput } from "../contract.js";
import { BOT_SCOPE } from "../owner/making.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { botPaths, prepareFolders } from "../paths.js";
import { makeKey } from "../store/key.js";
import { guardBuilt, programs, worldMissing, type Programs } from "./build.js";
import { program } from "./program.js";
import { connectRemote, type RemoteClient } from "./remote.mjs";
import { withStandIn } from "./stand-in.js";

export { worldMissing };

/** What the owner types in tests. */
export const TEST_PASSPHRASE = "seven quiet harbours 42";

/** Answers every order at once. */
export const answers = (text: string) => [process.execPath, "-e", "process.stdout.write(process.argv[1])", text, "{prompt}"];

export interface Landed { signature: string; payer: string; steps: string[]; who: string; slot: number; at: number; final: boolean }
export interface HouseService {
  name: string; category: string; summary: string; priceLamports: number | bigint; replyPrefix: string;
  inputs?: string[]; outputs?: string[]; deliverySecs?: number; noShow?: boolean; picture?: boolean;
}

/** The chain's own controls. `who` is a wallet's name: "bot", "buyer". */
export interface MarketControls {
  fund(address: string, sol: number): Promise<void>;
  /** Exactly so many lamports, also fewer than before. */
  setBalance(address: string, lamports: bigint): Promise<void>;
  fundUsdc(address: string, usdc: number): Promise<void>;
  /** The USDC account of this wallet is gone, so what comes for it stays with the marketplace. */
  loseUsdc(address: string): Promise<void>;
  /** Lamports. */
  balance(address: string): Promise<bigint>;
  /** Millionths. */
  usdc(address: string): Promise<bigint>;
  /** Moves the chain's clock alone. `World.sleep` moves every clock. */
  advance(seconds: number): Promise<void>;
  /** House providers take and deliver what was hired from them. Answers how many delivered. */
  workOnce(): Promise<number>;
  /** A house service. With `usdc` it is priced in USDC. */
  addService(service: HouseService, usdc?: number): Promise<string>;
  /** A house buyer's open job, paid in SOL. */
  postOpenJob(job: { title: string; instructions: string; sol: number; deadlineSeconds?: number; settlement?: "auto" | "contest"; brief?: Record<string, unknown> }): Promise<string>;
  openJob(task: string, action: "delivered" | "approve" | "turnDown" | "requestChanges"): Promise<boolean | undefined>;
  ruleOnTurnedDown(input: { task: string; payProvider: boolean }): Promise<void>;
  disputeTurnDown(input: { task: string; providerAgent: string }): Promise<void>;
  /** A published delivery or file by its sha-256. */
  delivery(hash: string): Promise<Buffer | null>;
  /** What buyers wrote about posted jobs for everybody to read. */
  reviews(): Promise<SignedTaskReview[]>;
  /** The site that keeps them does not answer so many times. */
  siteAway(times: number): Promise<void>;
  /** Every transaction the chain took, the oldest first. */
  landed(): Promise<Landed[]>;
  /** How many landed transactions hold this step, for one wallet or all. */
  count(step: string, who?: string): Promise<number>;
  cut(on: boolean, who?: string): Promise<void>;
  busy(ms: number, who?: string): Promise<void>;
  /** One account is not there yet for so long, although a scan names it: a node of the network that is behind. */
  behind(account: string, ms: number, who?: string): Promise<void>;
  loseAnswers(count: number, who?: string): Promise<void>;
  /** Cut this connection when the next send lands, before any follow-up read. */
  cutOnSend(who?: string): Promise<void>;
  dropSends(count: number, who?: string): Promise<void>;
  /** What a wallet asked the network for since the last time it was asked here, by method, the most first. */
  calls(who?: string): Promise<[method: string, times: number][]>;
  /** This wallet posts whatever it likes, as an older program does that asks nobody about the wording before it pays. */
  unasked(on: boolean, who?: string): Promise<void>;
  /** One call of this wallet in so many milliseconds, as a small connection answers. 0: as fast as it goes. */
  pace(ms: number, who?: string): Promise<void>;
  /** Dollars for one SOL, or null for no price. */
  price(usd: number | null): Promise<void>;
  /** true: from now on the network does not say which transaction ended a task. */
  forget(on: boolean): Promise<void>;
  /** false: from now on what lands is confirmed and not final yet. */
  finalize(on: boolean): Promise<void>;
  finality(signatures: string[]): Promise<({ signature: string } & Finality)[]>;
}

export interface PostInput {
  request: string;
  /** "1.00" in USDC, or a SOL amount. */
  usdc?: string; sol?: number;
  days?: number; checks?: string[]; files?: string[]; textOnly?: boolean; reviewSeconds?: number; key?: string; entries?: number;
}

/** Somebody else on the marketplace, with a wallet as Desktop has it: no guard, the test decides for its owner. */
export interface Party {
  readonly name: string;
  readonly main: string;
  readonly agentId: string;
  readonly address: string;
  readonly owner: WalletClient;
  readonly agent: WalletClient;
  /** Posts from the agent's own money and says yes to the exact quote. Answers once anyone can take it. */
  post(input: PostInput): Promise<JobView>;
  hire(listing: string, request: string, options?: Partial<MethodParams<"market.hire">>): Promise<JobView>;
  job(jobId: string): Promise<JobView>;
  /** Accepts and pays what was delivered, after reading it whole. */
  approve(jobId: string): Promise<JobView>;
  decide(jobId: string, action: ReviewAction, note: string): Promise<JobView>;
  /** Puts a service on offer and answers its listing once it is live. */
  offer(input: { name: string; summary: string; usdc?: string; sol?: number; deliverySecs?: number; places?: number }): Promise<string>;
  kill(): Promise<void>;
  restart(): Promise<void>;
}

/** A bot's folder after setup: passphrase set, the bot's wallet made and funded, nothing running. */
export interface BotHome {
  readonly name: string;
  readonly paths: BotPaths;
  readonly config: BotConfig;
  /** Base64, as channel and wallet want it. */
  readonly secret: string;
  readonly passphrase: string;
  /** Opens this home's wallet service. */
  readonly open: OpenWallet;
  /** The service opened and connected, for tests without a background part. */
  link(onEvent?: (event: WalletEvent) => void): Promise<TestLink>;
}
export interface TestLink extends WalletLink {
  readonly bot: WalletClient;
  /** One owner method with this home's passphrase. */
  yes<T>(method: string, params: unknown): Promise<T>;
}

export interface World {
  readonly dir: string;
  readonly market: MarketControls;
  /** Date.now() with every sleep added. */
  now(): number;
  party(name: string, money: { sol: number; usdc?: number }, options?: { executor?: string[] }): Promise<Party>;
  /** Opens the wallet service of any home, with the stand-in for what it lacks. */
  open(name: string, paths: BotPaths, options?: HomeOptions): OpenWallet;
  enrolledHome(money: { sol: number; usdc?: number; mainSol?: number; mainUsdc?: number }, options?: HomeOptions & { name?: string }): Promise<BotHome>;
  /** A computer where nobody set anything up. The first tool of a chat makes its wallet, and from then on `config` can be read. */
  newHome(options?: HomeOptions & { name?: string }): BotHome;
  /** An empty, private folder for a home. */
  folder(name: string): string;
  /** Every process stands still, every clock jumps, everything goes on. */
  sleep(ms: number): Promise<void>;
  /** A process that sleeps along (a background part started by the test). It needs `clockEnv`. */
  alsoSleeps(pid: number): void;
  readonly clockArgs: string[];
  readonly clockEnv: Record<string, string>;
  /** What opens this wallet service in another process: see testing/start.ts. */
  setting(name: string, paths: BotPaths, options?: HomeOptions): ServiceCommand;
  /** kill -9 for the wallet service of a home, whoever started it. */
  killWallet(paths: BotPaths): Promise<void>;
  close(): Promise<void>;
}
export interface HomeOptions {
  /** A program for claimed jobs, with "{prompt}" and any of {agent} {outbox} {files}. Default for a bot: none runs, it does the work by hand. */
  executor?: string[];
  /** Its check before every claim and before every run. Default for a bot: `agenc-market hand ready`. With an executor: always ready. */
  readiness?: string[];
  executorMs?: number;
  /** Give the wallet service as it is, without the stand-in. */
  bare?: boolean;
}

/** The marketplace refused an order that was on its way: the service had gone off offer in that moment. */
class Refused extends Error { constructor() { super("The marketplace refused the order."); } }

export async function eventually<T>(look: () => Promise<T | null | undefined | false> | T | null | undefined | false, what = "it", limitMs = 20_000): Promise<T> {
  const end = performance.now() + limitMs;
  let last: unknown;
  for (;;) {
    try { const value = await look(); if (value) return value; } catch (error) { last = error; }
    if (performance.now() > end) throw new Error(`Waited ${limitMs} ms for ${what}.`, last ? { cause: last } : undefined);
    await delay(60);
  }
}

/** Calls the methods the guarded service has beside the vendored ones. */
export function guard<M extends GuardMethod>(client: WalletClient, method: M, params: GuardMethods[M]["params"]): Promise<GuardMethods[M]["result"]> {
  return (client.call as unknown as (method: string, params: unknown) => Promise<GuardMethods[M]["result"]>)(method, params);
}

/** The owner's yes in a test: one owner method with the passphrase. */
export function asOwner(client: WalletClient, key: string) {
  return <T>(method: string, params: unknown) => guard(client, "owner.run", { secret: key, method, params }) as Promise<T>;
}

/** Limits that allow a small working day. */
export const sampleLimits = (now: number, change: Partial<LimitsInput> = {}): LimitsInput => ({
  until: now + 86_400_000, networkLamports: "50000000",
  work: { kinds: ["text", "files", "service"], jobs: 5, perJobCents: 200, totalCents: 500, minPayCents: 50 },
  buy: { orders: 5, perOrderCents: 300, totalCents: 1000, payAlone: false }, ...change,
});

/** Registers the bot's wallet for work: the stake, then jobs one by one by choice. */
export async function registerForWork(owner: WalletClient, agentId: string, run: <T>(method: string, params: unknown) => Promise<T>): Promise<void> {
  const quote = await owner.call("work.quoteManual", { agentId });
  await run("work.startManual", { agentId, fundingQuoteId: quote.quoteId });
  await eventually(async () => {
    const agent = (await owner.call("overview", { fresh: true })).agents.find(row => row.id === agentId);
    return agent?.earn.enabled && agent.earn.chooseOpenJobs && ["watching", "working"].includes(agent.earn.state);
  }, "the registration for work");
}

function firstLine(child: ChildProcess, what: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = "", said = "";
    child.stderr!.on("data", part => { said = (said + part).slice(-4000); });
    child.stdout!.on("data", part => { out += part; if (out.includes("\n")) resolve(out.slice(0, out.indexOf("\n"))); });
    child.once("exit", code => reject(new Error(`${what} ended with ${code}: ${said}`)));
  });
}
const lamports = (sol: number) => BigInt(Math.round(sol * 1e9));
const price = (input: { usdc?: string; sol?: number }) => input.usdc !== undefined
  ? parseUsdc(input.usdc) ?? (() => { throw new Error("Give USDC as \"1.00\"."); })() : { lamports: String(lamports(input.sol ?? 0)) };

export async function startWorld(options: { pollMs?: number; tickMs?: number; stepMs?: number; keepLogs?: boolean } = {}): Promise<World> {
  if (worldMissing) throw new Error(worldMissing);
  const code: Programs = await programs();
  const dir = mkdtempSync(join(tmpdir(), "bot-"));
  const clockFile = join(dir, "clock");
  writeFileSync(clockFile, "0");
  const clockArgs = ["--require", code.clock];
  const clockEnv = { AGENC_TEST_CLOCK: clockFile };
  let offset = 0;
  const now = () => Date.now() + offset;
  const chain = spawn(process.execPath, [...clockArgs, code.market, join(dir, "m.sock"), join(dir, "house")],
    { env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmpdir(), ...clockEnv }, stdio: ["pipe", "pipe", "pipe"] });
  const shape = await firstLine(chain, "The local chain");
  const remote: RemoteClient = await connectRemote(join(dir, "m.sock"), "test");
  const world = <T>(method: string, ...args: unknown[]) => remote.call("world", method, args) as Promise<T>;
  const alongside = new Set<number>();
  const wallets = new Set<BotPaths>();
  const parties = new Set<{ stop(): Promise<void> }>();
  const env = (name: string) => ({ ...clockEnv, AGENC_TEST_MARKET: join(dir, "m.sock"), AGENC_TEST_PARTY: name, AGENC_TEST_SHAPE: shape,
    AGENC_TEST_POLL_MS: String(options.pollMs ?? 300), AGENC_TEST_TICK_MS: String(options.tickMs ?? 1500), AGENC_TEST_STEP_MS: String(options.stepMs ?? 300), AGENC_TEST_GUARD: guardBuilt ? "1" : "0" });
  const argv = [process.execPath, ...clockArgs, code.wallet];
  /** The program people install. The wallet service asks it whether the bot is there. */
  const installed = await program();

  const market: MarketControls = {
    fund: (address, sol) => world("fund", address, lamports(sol)),
    setBalance: (address, amount) => world("setBalance", address, amount),
    fundUsdc: (address, usdc) => world("fundUsdc", address, BigInt(Math.round(usdc * 1e6))),
    loseUsdc: address => world("loseUsdc", address),
    balance: address => world("balance", address),
    usdc: address => world("usdc", address),
    advance: seconds => world("advance", seconds),
    workOnce: () => world("workOnce"),
    async addService(service, usdc) {
      const listing = await world<string>("addService", { ...service, priceLamports: BigInt(service.priceLamports) });
      if (usdc !== undefined) await world("priceInUsdc", listing, BigInt(Math.round(usdc * 1e6)));
      return listing;
    },
    postOpenJob: ({ sol, ...job }) => world("postOpenJob", { ...job, rewardLamports: lamports(sol) }),
    openJob: (task, action) => world("openJob", task, action),
    ruleOnTurnedDown: input => world("ruleOnTurnedDown", input),
    disputeTurnDown: input => world("disputeTurnDown", input),
    delivery: async hash => { const bytes = await world<Uint8Array | null>("delivery", hash); return bytes && Buffer.from(bytes); },
    reviews: () => world("reviews"),
    siteAway: times => world("siteAway", times),
    landed: () => world("landed"),
    count: async (step, who) => (await world<Landed[]>("landed")).filter(row => row.steps.includes(step) && (who === undefined || row.who === who)).length,
    cut: (on, who = "bot") => world("cut", on, who),
    busy: (ms, who = "bot") => world("busy", ms, who),
    behind: (account, ms, who = "bot") => world("behind", account, ms, who),
    loseAnswers: (count, who = "bot") => world("loseAnswers", count, who),
    cutOnSend: (who = "bot") => world("cutOnSend", who),
    dropSends: (count, who = "bot") => world("dropSends", count, who),
    calls: async (who = "bot") => (await world<[string, number][]>("calls", who)).sort((a, b) => b[1] - a[1]),
    unasked: (on, who = "bot") => world("unasked", on, who),
    pace: (ms, who = "bot") => world("pace", ms, who),
    price: usd => world("price", usd),
    forget: on => world("forget", on),
    finalize: on => world("finalize", on),
    finality: signatures => world("finality", signatures),
  };

  const pidOf = (paths: BotPaths): number | null => {
    const file = join(paths.wallet, "practice", "service.lock", "pid");
    let pid: number;
    try {
      pid = Number(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    try { process.kill(pid, 0); return pid; } catch { return null; }
  };
  async function killWallet(paths: BotPaths): Promise<void> {
    const pid = pidOf(paths);
    if (pid === null) return;
    process.kill(pid, "SIGKILL");
    await eventually(() => pidOf(paths) === null, "the wallet service to be gone");
  }
  /** The start-up fields for jobs. A bot gets the ones of the program itself, with this world's clock for its check. */
  function earnLine(paths: BotPaths, home: HomeOptions = {}, bot = false) {
    if (bot && !home.executor) {
      const { earn } = startLine(paths, "sandbox", [process.execPath, ...clockArgs, installed, "hand"]);
      return { earn: { ...earn, executor: { ...earn.executor, envAllowlist: Object.keys(clockEnv), ...(home.readiness && { readiness: { argv: home.readiness, timeoutMs: 20_000 } }) } } };
    }
    return { earn: { chosenRoomSetting: paths.takeJobs, executor: {
      argv: home.executor ?? [process.execPath, "-e", "process.exit(3)", "{prompt}"], mode: "sandboxed", jobRoom: true, isolatedJobRoom: true, envAllowlist: [], timeoutMs: home.executorMs ?? 30 * 60_000,
      readiness: { argv: home.readiness ?? [process.execPath, "-e", "process.exit(0)"], timeoutMs: 20_000 },
    } } };
  }
  const logTo = (name: string) => (line: string) => { if (options.keepLogs) console.log(name + " " + line); };

  function open(name: string, paths: BotPaths, home: HomeOptions = {}): OpenWallet {
    wallets.add(paths);
    const genuine = openService({ argv, env: env(name), line: earnLine(paths, home, true) });
    return home.bare ? genuine : withStandIn(genuine, join(paths.home, "stand-in.json"), { now, finality: signatures => market.finality(signatures) });
  }
  function folder(name: string): string {
    const paths = botPaths(join(dir, name));
    prepareFolders(paths);
    writeFileSync(paths.takeJobs, '{"takeJobsFromOthers":true}\n', { mode: 0o600 });
    return paths.home;
  }

  async function enrolledHome(money: { sol: number; usdc?: number; mainSol?: number; mainUsdc?: number }, home: HomeOptions & { name?: string } = {}): Promise<BotHome> {
    const name = home.name ?? "bot";
    const paths = botPaths(folder(name));
    const machine = makeKey(paths.machineKey);
    const opener = open(name, paths, home);
    const start = (onEvent: (event: WalletEvent) => void = () => {}) => opener({ paths, network: "sandbox", unlockSecret: machine, onEvent, log: logTo(name) });
    const link = await start();
    const { main } = await link.owner.call("overview", { localOnly: true });
    const salt = saltOf(main.address);
    const secret = (await ownerSecret(Buffer.from(TEST_PASSPHRASE), salt)).toString("base64");
    await guard(link.owner, "owner.enroll", { secret });
    const agent = await asOwner(link.owner, secret)<AgentView>("agents.create", { name: "Bot", scope: BOT_SCOPE });
    await market.fund(agent.address, money.sol);
    await market.fund(main.address, money.mainSol ?? 1);
    if (money.usdc) await market.fundUsdc(agent.address, money.usdc);
    if (money.mainUsdc) await market.fundUsdc(main.address, money.mainUsdc);
    const config: BotConfig = { v: 1, version: "0.0.0-test", network: "sandbox", createdAt: now(), ownerSalt: salt, agentId: agent.id, bot: agent.address, owner: main.address };
    writeFileSync(paths.config, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    await link.close();
    return { name, paths, config, secret, passphrase: TEST_PASSPHRASE, open: opener,
      async link(onEvent) {
        // No background part runs, so the test itself is the bot that waits for work.
        writeFileSync(paths.waiting, JSON.stringify({ until: now() + 7 * 86_400_000 }) + "\n", { mode: 0o600 });
        const opened = await start(onEvent);
        return { ...opened, bot: await opened.agent(agent.id), yes: asOwner(opened.owner, secret) };
      } };
  }

  function newHome(home: HomeOptions & { name?: string } = {}): BotHome {
    const name = home.name ?? "bot", paths = botPaths(folder(name)), nothing = () => { throw new Error("This wallet has no passphrase of a person."); };
    rmSync(paths.takeJobs, { force: true });
    return { name, paths, get config() { return JSON.parse(readFileSync(paths.config, "utf8")) as BotConfig; }, get secret() { return nothing(); }, get passphrase() { return nothing(); }, open: open(name, paths, home), link: async () => nothing() };
  }

  async function party(name: string, money: { sol: number; usdc?: number }, partyOptions: { executor?: string[] } = {}): Promise<Party> {
    const paths = botPaths(folder(name));
    wallets.add(paths);
    const unlockSecret = randomBytes(32).toString("base64");
    let child: ChildProcess;
    let owner!: WalletClient, agent!: WalletClient, view!: AgentView, main!: string;
    async function start() {
      const ownerToken = randomBytes(32).toString("hex");
      rmSync(paths.walletSocket, { force: true });
      child = spawn(argv[0]!, [...argv.slice(1), "serve", "--network", "sandbox", "--data-dir", paths.wallet, "--socket", paths.walletSocket],
        { env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmpdir(), ...env(name) }, stdio: ["pipe", "pipe", "pipe"] });
      child.stdin!.on("error", () => {});
      if (options.keepLogs) child.stderr!.on("data", part => process.stdout.write(name + " " + part));
      child.stdin!.write(JSON.stringify({ unlockSecret, ownerToken, ...earnLine(paths, partyOptions, false) }) + "\n");
      const ready = JSON.parse(await firstLine(child, "The wallet of " + name)) as { socket: string; mainAddress: string };
      main = ready.mainAddress;
      owner = await connectWallet({ socketPath: ready.socket, token: ownerToken });
      await owner.call("polls.set", { visible: true, looking: true });
      view = (await owner.call("overview", { localOnly: true })).agents[0] ?? await owner.call("agents.create", { name });
      agent = await connectWallet({ socketPath: ready.socket, token: ownerToken, actAs: view.id });
    }
    async function stop() {
      owner?.close(); agent?.close();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const ended = new Promise(resolve => child.once("exit", resolve));
      child.stdin!.end();
      const hard = setTimeout(() => child.kill("SIGKILL"), 8000);
      await ended;
      clearTimeout(hard);
    }
    await start();
    await market.fund(view.address, money.sol);
    await market.fund(main, 1);
    if (money.usdc) await market.fundUsdc(view.address, money.usdc);
    parties.add({ stop });

    const job = async (jobId: string) => (await owner.call("jobs.get", { jobId })).job;
    async function yes({ job: made, approval }: { job: JobView; approval: ApprovalView | null }): Promise<JobView> {
      return approval ? (await owner.call("approvals.decide", { approvalId: approval.id, approve: true })).job : made;
    }
    async function hired(listing: string, request: string, more: Partial<MethodParams<"market.hire">> = {}): Promise<JobView> {
      const { services } = await owner.call("market.find", { query: listing });
      const service = services.find(row => row.listing === listing);
      if (!service) throw new Error("That service is not on offer.");
      const made = await yes(await agent.call("market.hire", { agentId: view.id, listing, request, idempotencyKey: randomUUID(),
        ...(service.price.mint && { expectedMint: service.price.mint, expectedPriceLamports: service.price.units ?? service.price.lamports }), ...more }));
      const seen = await eventually(async () => { const now = await job(made.id); return now.status === "failed" || (now.task && now.status !== "starting") ? now : null; }, "the hire");
      if (seen.status === "failed") throw new Refused();
      return seen;
    }
    const self: Party = {
      name, get main() { return main; }, get agentId() { return view.id; }, get address() { return view.address; },
      get owner() { return owner; }, get agent() { return agent; }, job,
      async post(input) {
        const made = await yes(await agent.call(input.entries ? "market.postContest" : "market.post", { agentId: view.id, request: input.request, reward: price(input),
          deadlineDays: input.days ?? 2, ...(input.entries && { contestEntries: input.entries }),
          ...(input.checks && { acceptance: input.checks }), ...(input.reviewSeconds && { reviewWindowSecs: input.reviewSeconds }),
          ...((input.files || input.textOnly === false) && { outputs: { requiredFiles: input.files ?? [], allowTextOnly: input.textOnly ?? !input.files } }),
          idempotencyKey: input.key ?? randomUUID() } as MethodParams<"market.postContest">));
        return eventually(async () => { const seen = await job(made.id); return seen.task && seen.status === "waiting" ? seen : null; }, "the posted job");
      },
      async hire(listing, request, more) {
        // A service goes off and comes back with whoever waits for orders. A buyer who is refused in such a moment, before
        // or by the marketplace, orders again, as a person does.
        for (const end = performance.now() + 90_000;; await delay(500)) {
          try { return await hired(listing, request, more); }
          catch (error) { if (performance.now() > end || !(error instanceof Refused || /^That service is not (?:on offer|taking jobs right now)\.$/.test((error as Error).message))) throw error; }
        }
      },
      async approve(jobId) {
        await eventually(async () => (await job(jobId)).status === "delivered", "the delivery");
        const { quote } = await eventually(async () => { const record = await owner.call("jobs.reviewRecord", { jobId, termsOnly: true }); return record.quote && record; }, "the terms");
        const { result } = await owner.call("jobs.delivery", { jobId });
        const files = result.files.map(file => [file.name, file.type, file.bytes, file.sha256]);
        const shown = { jobId, claim: quote!.claim!, generation: quote!.claimGeneration!, round: quote!.submissionCount, hash: result.hash!,
          displayHash: createHash("sha256").update(JSON.stringify([result.text, files])).digest("hex") };
        return (await owner.call("jobs.approve", { jobId, quoteId: quote!.id, shown })).job;
      },
      async decide(jobId, action, note) {
        if (action !== "dispute") await eventually(async () => (await job(jobId)).status === "delivered", "the delivery");
        const { draft } = await owner.call("jobs.draftReview", { jobId, action, note });
        return (await owner.call("jobs.confirmReview", { jobId, review: draft })).job;
      },
      async offer({ name: title, summary, deliverySecs, places, ...cost }) {
        const offer = { name: title, summary, price: price(cost), ...(deliverySecs && { deliverySecs }), ...(places && { terms: { ...DEFAULT_SELLER_TERMS, maxOpenJobs: places } }) };
        // A quote is out of date once the agent's money moved, as when it takes a job. The seller asks for a new one, as a person does.
        for (const end = performance.now() + 20_000;; await delay(500)) {
          const quote = await owner.call("earn.quote", { agentId: view.id, offer: { ...offer, enableEarns: true } });
          try {
            await owner.call("earn.offer", { agentId: view.id, fundingQuoteId: quote.quoteId,
              offer: { ...offer, enableEarns: true, ...(quote.offerPrice && !quote.offerPrice.mint && { price: { lamports: quote.offerPrice.lamports } }) } });
            break;
          } catch (error) { if (performance.now() > end || (error as { code?: string }).code !== "PRICE_CHANGED") throw error; }
        }
        return eventually(async () => {
          const found = (await owner.call("overview", { fresh: true })).agents.find(row => row.id === view.id)!.earn.offers.find(row => row.name === title);
          return found?.status === "live" && found.listing;
        }, "the service to be live", 30_000);
      },
      async kill() { owner.close(); agent.close(); await killWallet(paths); },
      async restart() { await stop(); await start(); },
    };
    return self;
  }

  return {
    dir, market, now, party, open, enrolledHome, newHome, folder, killWallet, clockArgs, clockEnv,
    setting: (name, paths, home) => { wallets.add(paths); return { argv, env: env(name), line: earnLine(paths, home, true) }; },
    alsoSleeps: pid => { alongside.add(pid); },
    async sleep(ms) {
      const asleep = [chain.pid!, ...alongside, ...[...wallets].map(pidOf).filter((pid): pid is number => pid !== null)];
      for (const pid of asleep) try { process.kill(pid, "SIGSTOP"); } catch { /* it is gone */ }
      offset += ms;
      writeFileSync(clockFile + ".part", String(offset));
      writeFileSync(clockFile, String(offset));
      await delay(80);
      // The chain first: a wallet that wakes up must not read yesterday's time from it.
      process.kill(chain.pid!, "SIGCONT");
      await world("wake", ms);
      for (const pid of asleep) try { process.kill(pid, "SIGCONT"); } catch { /* it is gone */ }
      await delay(60);
    },
    async close() {
      await Promise.all([...parties].map(one => one.stop().catch(() => {})));
      await Promise.all([...wallets].map(paths => killWallet(paths).catch(() => {})));
      remote.close();
      chain.stdin!.end();
      await new Promise(resolve => { if (chain.exitCode !== null) resolve(0); else { chain.once("exit", resolve); setTimeout(() => chain.kill("SIGKILL"), 3000).unref(); } });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export { USDC_MINT };
