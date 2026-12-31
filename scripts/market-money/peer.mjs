// Test peer. Only the stock local LiteSVM fixture can be opened here.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";

const root = process.env.AGENC_PROTOCOL_DIR;
const { AgencWallet, startSandbox } = await import(pathToFileURL(resolve(root, "packages/agenc-wallet/dist/index.js")));
const SOL = 1_000_000_000n;
let interrupt = false, unresolved = false;
const sandbox = await startSandbox({
  followWallClock: false,
  transport: base => ({ ...base, async sendAndConfirm(tx) {
    if (interrupt) { interrupt = false; throw new Error("Disconnected before broadcast"); }
    return base.sendAndConfirm(tx);
  } }),
});
const listing = await sandbox.addService({ name: "Poetry", category: "writing", summary: "A three-line poem.",
  priceLamports: 2000000n, replyPrefix: "Spring rain on leaves." });
const config = { chain: { ...sandbox.chain, reviewSendOutcome: receipt => unresolved ? Promise.resolve("pending") :
  sandbox.chain.reviewSendOutcome(receipt) }, dataDir: mkdtempSync(resolve(tmpdir(), "card-wallet-")),
  unlockSecret: randomBytes(32), now: Date.now, services: sandbox.services, prices: sandbox.prices,
  reviewRelay: async () => Response.json({ verified: true }) };
const w = { wallet: await AgencWallet.open(config), sandbox, listing,
  reopen: () => AgencWallet.open(config), balance: address => sandbox.chain.getBalance(address) };
sandbox.fund(w.wallet.mainAddress, 5n * SOL);
async function confirmPayout(wallet, jobId) {
  const { quote } = await wallet.reviewRecord(jobId, undefined, { termsOnly: true });
  // The wallet pays only for the delivery the person was shown, named by its text and files.
  const full = await wallet.jobDelivery(jobId, true);
  const shown = { jobId, claim: quote.claim, generation: quote.claimGeneration, round: quote.submissionCount, hash: full.hash,
    displayHash: createHash("sha256").update(JSON.stringify([full.text, full.files.map(f => [f.name, f.type, f.bytes, f.sha256])])).digest("hex") };
  return wallet.approveJob(jobId, undefined, true, undefined, quote.id, undefined, undefined, shown);
}
const buyer = await w.wallet.createAgent("Writer");
await w.wallet.fundAgent(buyer.id, { lamports: String(SOL) });
const request = await w.wallet.quotePost({ request: "Write a poem.", reward: { lamports: "20000000" } });
const job = await w.wallet.decideApproval(request.approval.id, true);
await w.sandbox.workOnce();
await w.wallet.getJob(job.id, true);
await confirmPayout(w.wallet, job.id);
// The marketplace wants a second between two purchases, and this chain's clock stands still by itself.
w.sandbox.advanceClock(2);
const reviewer = await w.wallet.createAgent("Reviewer");
const hiring = await w.wallet.hire({ agentId: reviewer.id, listing: w.listing, request: "A haiku about the sea." });
await w.wallet.decideApproval(hiring.approval.id, true);
await w.sandbox.workOnce();
await w.wallet.getJob(hiring.job.id, true);
await confirmPayout(w.wallet, hiring.job.id);
w.sandbox.advanceClock(2);
const contest = await w.wallet.quotePost({ request: "A second poem.", reward: { lamports: "90000001" }, contestEntries: 2,
  reviewWindowSecs: 60, deadline: await w.sandbox.chain.clusterTime() + 900 });
const entry = await w.wallet.decideApproval(contest.approval.id, true);
w.sandbox.advanceClock(901);
const refund = await w.wallet.refundJob(entry.id, true);
await w.wallet.decideContest(entry.id, refund.contestQuote.id, true);
await w.wallet.tick();
const stake = await w.wallet.quoteContestRetirement(entry.id);
const transfer = await w.wallet.quoteTransfer({ kind: "reclaim", agentId: buyer.id, amount: "all" });
const state = { transfer, stake, history: w.wallet.moneyHistory({ account: w.wallet.mainAddress, limit: 3 }), reputation: (await w.wallet.getJob(job.id, true)).reputation };
let before;
const methods = {
  initial: () => state,
  async confirm(id) {
    before = await w.balance(w.wallet.mainAddress);
    interrupt = unresolved = true;
    state.outcome = await w.wallet.confirmTransfer(id);
  },
  async reconnect() {
    await w.wallet.close();
    w.wallet = await w.reopen();
    state.reopened = true;
    if (await w.balance(w.wallet.mainAddress) !== before) throw new Error("Reopening sent money");
  },
  async rpc(method, params) {
    if (method === "wallet.moneyHistory") return { ok: true, result: w.wallet.moneyHistory(params) };
    if (method === "wallet.pendingTransfers") return { ok: true, result: await w.wallet.pendingTransfers() };
    if (method === "wallet.operationOutcome") {
      const result = await w.wallet.operationOutcome(params.id);
      if (await w.balance(w.wallet.mainAddress) !== before) throw new Error("A read sent money");
      return { ok: true, result };
    }
    if (method !== "wallet.confirmTransfer" || params.id !== transfer.id) throw new Error("Unexpected RPC");
    unresolved = false;
    state.outcome = await w.wallet.confirmTransfer(params.id);
    if (await w.balance(w.wallet.mainAddress) - before !== BigInt(transfer.credit.lamports)) throw new Error("Incorrect transfer credit");
    await w.wallet.tick();
    state.history = w.wallet.moneyHistory({ account: w.wallet.mainAddress, limit: 3 });
    return { ok: true, result: state.outcome };
  },
  async quote(score) { state.ratingQuote = await w.wallet.quoteRating(hiring.job.id, score, true); },
  async rate(id, score) { state.actualStars = (await w.wallet.rateJob(hiring.job.id, score, true, undefined, id)).rating; },
  async review(stars, text) { state.review = (await w.wallet.publishOrdinaryReview(job.id, stars, text)).review; },
  async retire(id) {
    state.retired = await w.wallet.retireContestRegistration(id);
    const change = await w.sandbox.chain.accountChange(w.wallet.mainAddress, state.retired.signature);
    if (change?.delta !== stake.netCredit.lamports || state.retired.actualCreditLamports !== stake.credit.lamports)
      throw new Error("Incorrect credit in the retirement receipt");
  },
};
process.on("message", async ({ id, action, args }) => {
  try { const result = await methods[action](...args); process.send({ id, state: result ?? state }); }
  catch (e) { process.send({ id, error: e.message }); }
});
process.on("disconnect", async () => { await w.wallet.close(); process.exit(0); });
process.send({ ready: true });
