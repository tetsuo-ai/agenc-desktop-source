// A complete marketplace in a process of its own: the compiled program in litesvm, its moderator, the hosted texts and
// deliveries, SOL and USDC. Wallets connect to it over a socket, so they can be killed and started again while the
// chain goes on. Every fault a network has can be switched on per wallet. Tests only.
//
//   node market.mjs <socket> <work folder>      ends when stdin closes
import { AsyncLocalStorage } from "node:async_hooks";
import { getAddressEncoder, getCompiledTransactionMessageDecoder, getSignatureFromTransaction, lamports, some } from "@solana/kit";
import { AGENC_COORDINATION_PROGRAM_ADDRESS as PROGRAM, AgencCoordinationInstruction, getRewardMintEncoder,
  getServiceListingDecoder, getServiceListingEncoder, identifyAgencCoordinationInstruction } from "@tetsuo-ai/marketplace-sdk";
import { readProtocolConfig } from "agenc-wallet/market.js";
import { startSandbox } from "agenc-wallet/sandbox.js";
import { allowlist, ata, SPL, USDC } from "agenc-wallet/token.js";
import { inTransportScope } from "agenc-wallet/transport-scope.js";
import { serveRemote } from "./remote.mjs";

const [socketPath, workDir] = process.argv.slice(2);
const SYSTEM = "11111111111111111111111111111111";
const key = value => getAddressEncoder().encode(value);
const caller = new AsyncLocalStorage();

/** Every transaction the chain took, the oldest first: what a test counts. */
const landed = [];
const failed = new Set();
let raw;
let finalizing = true;
let usdPerSol = 100;
const faults = new Map();
const faultsOf = who => {
  if (!faults.has(who)) faults.set(who, { cut: false, busyUntil: 0, loseAnswers: 0, dropSends: 0, calls: new Map(), paceMs: 0, turn: 0 });
  return faults.get(who);
};

function stepsOf(tx) {
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  return (message.instructions ?? []).map(ix => {
    const program = message.staticAccounts[ix.programAddressIndex];
    if (program === SYSTEM) return "transfer";
    if (program === "ComputeBudget111111111111111111111111111111") return "budget";
    if (program === SPL) return "token";
    if (program !== PROGRAM) return program.slice(0, 8);
    try { return AgencCoordinationInstruction[identifyAgencCoordinationInstruction({ data: Uint8Array.from(ix.data ?? []) })]; }
    catch { return "agenc"; }
  }).filter(step => step !== "budget");
}

const sandbox = await startSandbox({ workDir, transport: base => {
  raw = { ...base, async sendAndConfirm(tx, beforeSend) {
    const signature = getSignatureFromTransaction(tx);
    try {
      const result = await base.sendAndConfirm(tx, beforeSend);
      const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
      landed.push({ signature, payer: message.staticAccounts[0], steps: stepsOf(tx), who: caller.getStore() ?? "market",
        slot: 1000 + landed.length, at: Date.now(), final: finalizing });
      return result;
    } catch (error) { failed.add(signature); throw error; }
  } };
  return raw;
} });
const { svm } = sandbox.market;

function put(address, data, programAddress = SPL, funded = 5_000_000n) {
  svm.setAccount({ address, data: Uint8Array.from(data), programAddress, executable: false, lamports: lamports(funded), space: BigInt(data.length) });
}
function units(address) {
  const account = svm.getAccount(address);
  return account.exists && account.data.length === 165 ? Buffer.from(account.data).readBigUInt64LE(64) : 0n;
}
async function setUsdc(owner, amount) {
  const account = Buffer.alloc(165);
  account.set(key(USDC));
  account.set(key(owner), 32);
  account.writeBigUInt64LE(amount, 64);
  account[108] = 1;
  put(await ata(owner), account);
}
// The two accounts that make USDC a currency of this marketplace, with the live network's minimums.
{
  const mint = Buffer.alloc(82);
  mint[44] = 6;
  mint[45] = 1;
  mint.writeBigUInt64LE(100_000_000_000n, 36);
  put(USDC, mint);
  const [entry, bump] = await allowlist();
  put(entry, getRewardMintEncoder().encode({ mint: USDC, decimals: 6, enabled: true, minReward: 1_000_000n, minDeposit: 300_000n, minBond: 600_000n, bump }), PROGRAM);
  await setUsdc((await readProtocolConfig(sandbox.chain)).treasury, 0n);
}

// The wallet service asks its chain. Tests can hold the answer back with finalize(false).
sandbox.chain.finality = async signatures => world.finality(signatures);
// As on the live network: this look knows what paid a task, not what ended a turn-down. And a network can have forgotten both.
const PAYS = new Set(["AcceptTaskResult", "AutoAcceptTaskResult", "CompleteTask", "ResolveDispute", "ResolveRejectFrozen"]);
let forgets = false;
for (const name of ["findSettlementSignature", "findEndSignature"]) {
  const look = sandbox.chain[name];
  if (look) sandbox.chain[name] = async (...args) => {
    const signature = forgets ? null : await look(...args);
    return name === "findEndSignature" || landed.some(row => row.signature === signature && row.steps.some(step => PAYS.has(step))) ? signature : null;
  };
}

const openJobs = new Map();
/** What buyers wrote about posted jobs, by the page it stands on. One for each job, as on the site. */
const reviews = new Map();
let siteAway = 0;
const world = {
  reviews: () => [...reviews.values()],
  siteAway(times) { siteAway = times; },
  fund(address, amount) { sandbox.fund(address, BigInt(amount)); },
  /** Exactly this much, also less than before: for tests at the edge of what is enough. */
  setBalance(address, amount) { svm.setAccount({ ...svm.getAccount(address), lamports: lamports(BigInt(amount)) }); },
  async fundUsdc(address, amount) { await setUsdc(address, units(await ata(address)) + BigInt(amount)); },
  /** The USDC account of this wallet is gone, with what was in it. What comes then stays with the marketplace. */
  async loseUsdc(address) { put(await ata(address), Buffer.alloc(0), SYSTEM, 0n); },
  balance: address => BigInt(svm.getBalance(address) ?? 0n),
  usdc: async address => units(await ata(address)),
  exists: address => svm.getAccount(address).exists === true,
  advance(seconds) { sandbox.advanceClock(seconds); },
  clock: () => Number(svm.getClock().unixTimestamp),
  /** The network goes on while a computer sleeps: its clock, and what was signed long before cannot land any more. */
  wake(ms) {
    if (ms >= 90_000) sandbox.market.expireBlockhash();
    return sandbox.chain.clusterTime();
  },
  workOnce: () => sandbox.workOnce(),
  addService: service => sandbox.addService({ ...service, priceLamports: BigInt(service.priceLamports) }),
  /** Practice services have a SOL price. This one gets a USDC price, as peer.mjs of the Desktop checks does it. */
  async priceInUsdc(listing, amount) {
    const account = svm.getAccount(listing);
    const data = getServiceListingEncoder().encode({ ...getServiceListingDecoder().decode(account.data), price: BigInt(amount), priceMint: some(USDC) });
    svm.setAccount({ ...account, data: Uint8Array.from(data), space: BigInt(data.length) });
  },
  async postOpenJob(job) {
    const open = await sandbox.postOpenJob({ ...job, rewardLamports: BigInt(job.rewardLamports) });
    openJobs.set(open.task, open);
    return open.task;
  },
  openJob: (task, action) => openJobs.get(task)[action](),
  ruleOnTurnedDown: input => sandbox.ruleOnTurnedDown(input),
  disputeTurnDown: input => sandbox.disputeTurnDown(input),
  setAgentSuspended: input => sandbox.setAgentSuspended(input),
  delivery: hash => sandbox.deliveries.get(hash) ?? null,
  deliveries: () => [...sandbox.deliveries.keys()],
  landed: (from = 0) => landed.slice(from),
  /** Every call of this wallet fails as with the cable pulled. */
  cut(on, who) { faultsOf(who).cut = on; },
  /** Every call of this wallet is turned away as "too many requests" for so long. */
  busy(ms, who) { faultsOf(who).busyUntil = Date.now() + ms; },
  /** The next sends of this wallet land, and their answer is lost. */
  loseAnswers(count, who) { faultsOf(who).loseAnswers = count; },
  cutOnSend(who) { faultsOf(who).cutOnSend = true; },
  /** The next sends of this wallet are lost before they reach the chain. */
  dropSends(count, who) { faultsOf(who).dropSends = count; },
  /** For this wallet an account is not there yet, as on a node of the network that is some seconds behind. A scan names it all the same. */
  behind(account, ms, who) { faultsOf(who).behind = { account, until: Date.now() + ms }; },
  /** What this wallet asked the network for since the last time, by method. */
  calls(who) { const { calls } = faultsOf(who); const seen = [...calls]; calls.clear(); return seen; },
  /** This wallet posts whatever it likes, as an older program does that asks nobody about the wording before it pays. */
  unasked(on, who) { faultsOf(who).unasked = on; },
  /** Every call of this wallet waits its turn, one in so many milliseconds. 0: as fast as it goes. */
  pace(ms, who) { Object.assign(faultsOf(who), { paceMs: ms, turn: 0 }); },
  price(usd) { usdPerSol = usd; },
  /** true: the network does not say any more which transaction ended a task. */
  forget(on) { forgets = on; },
  /** false: what lands from now on is confirmed and not final. true: everything is final. */
  finalize(on) { finalizing = on; if (on) for (const row of landed) row.final = true; },
  finality: signatures => signatures.map(signature => {
    const row = landed.find(entry => entry.signature === signature);
    if (row) return row.final ? { signature, state: "finalized", slot: row.slot, at: row.at } : { signature, state: "pending" };
    return { signature, state: failed.has(signature) ? "failed" : "unknown" };
  }),
};

const lost = why => Object.assign(new TypeError("fetch failed", { cause: Object.assign(new Error(why), { code: "ECONNRESET" }) }));
class RpcBusyError extends Error {
  constructor(retryAt) { super("The Solana connection is busy (429). Background checks are paused."); this.name = "RpcBusyError"; this.retryAt = retryAt; }
}

async function answer(who, target, method, args, flags) {
  if (target === "world") {
    if (!Object.hasOwn(world, method)) throw new Error("Unknown control " + method);
    return world[method](...args);
  }
  const fault = faultsOf(who);
  if (target !== "prices") fault.calls.set(method, (fault.calls.get(method) ?? 0) + 1);
  if (fault.paceMs > 0 && target !== "prices") {
    // One after the other, as a connection that takes so many a second.
    fault.turn = Math.max(fault.turn, Date.now()) + fault.paceMs;
    await new Promise(resolve => setTimeout(resolve, fault.turn - Date.now()));
  }
  if (fault.cut) throw lost("connect ECONNREFUSED");
  if (fault.busyUntil > Date.now()) throw new RpcBusyError(fault.busyUntil);
  if (target === "prices") return usdPerSol;
  if (target === "site") {
    const [url, body] = args, packet = JSON.parse(body), { review } = packet;
    if (url !== `https://agenc.ag/api/task-reviews/${review.task}` || !review.text) return { verified: false };
    if (siteAway > 0) { siteAway--; throw lost("connect ECONNREFUSED"); }
    if (!reviews.has(url)) reviews.set(url, packet);
    return { verified: reviews.get(url).signature === packet.signature };
  }
  if (target === "send") {
    const [tx] = args;
    if (fault.dropSends > 0) { fault.dropSends--; throw lost("connect ECONNREFUSED"); }
    // The sandbox keeps the receipts of failed and paid sends only for a send inside a transport scope.
    const send = () => sandbox.chain.sendSigned(tx);
    const signature = await (flags.scoped
      ? inTransportScope({ signal: new AbortController().signal, sending() {}, confirmed() {} }, send) : send());
    if (fault.cutOnSend) {
      fault.cutOnSend = false;
      fault.cut = true;
      throw lost("read ECONNRESET");
    }
    if (fault.loseAnswers > 0) { fault.loseAnswers--; throw lost("read ECONNRESET"); }
    return { signature, logs: [] };
  }
  if (target === "transport") return raw[method](...args);
  if (target === "gpa") return sandbox.chain.gpa.getProgramAccounts(...args);
  if (target === "chain") {
    const missing = account => account === fault.behind?.account && fault.behind.until > Date.now();
    if (["readAccount", "readAccountInfo", "readRawAccount"].includes(method) && missing(args[0])) return null;
    const value = await sandbox.chain[method](...args);
    return method === "readRawAccounts" ? value.map((row, i) => missing(args[0][i]) ? null : row) : value;
  }
  if (target === "thread") return sandbox.services.taskThreadTransport[method](...args);
  if (target === "services") {
    if (method === "upload") {
      const reply = await sandbox.services.resultUploader().fetch("https://sandbox.invalid/results", { method: "POST", body: args[0] });
      return { status: reply.status, body: await reply.text() };
    }
    if (method === "fetchResult") {
      const misses = [];
      const value = await sandbox.services.fetchResult({ ...args[0], onMiss: (...why) => misses.push(why) });
      return { value, misses };
    }
    if (method === "fetchFile") {
      const misses = [];
      return { value: await sandbox.services.fetchFile(args[0], why => misses.push([why])), misses };
    }
    const said = await sandbox.services[method](...args);
    return method === "checkWords" && fault.unasked ? { ...said, verdict: "clean", reasons: [] } : said;
  }
  throw new Error("Unknown call " + target);
}

const server = await serveRemote(socketPath, (who, ...call) => caller.run(who, () => answer(who, ...call)));
process.stdout.write(JSON.stringify({ ready: true, chain: Object.keys(sandbox.chain).filter(name => typeof sandbox.chain[name] === "function"),
  services: Object.keys(sandbox.services).filter(name => typeof sandbox.services[name] === "function"),
  fileLinkPrefix: sandbox.services.fileLinkPrefix, fee: String(sandbox.chain.transferFeeLamports) }) + "\n");
process.stdin.resume();
process.stdin.once("end", () => { server.close(); process.exit(0); });
