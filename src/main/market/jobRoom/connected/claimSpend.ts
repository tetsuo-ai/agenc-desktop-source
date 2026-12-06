import { remainingModelCents } from "../modelMoney.js";
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, readdirSync, statSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

export interface ClaimSpend {
  readonly task: string;
  readonly receipt: string;
  readonly round: string;
}

const receiptName = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.receipt$/;

function cents(path: string): number {
  const text = readFileSync(path, "utf8");
  if (!/^[1-9]\d{0,8}$/.test(text)) throw new Error("Invalid wallet reservation.");
  return Number(text);
}

// The wallet reserves each claim round before starting this program. An absent
// or unknown receipt charges its whole reservation against the claim.
export function takeClaimReservation(claim: ClaimSpend, pay: number, executor = "claude-code", resume = false) {
  const { task, receipt } = claim;
  const dir = dirname(receipt);
  if (!isAbsolute(receipt) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task) ||
      basename(dir) !== task || basename(dirname(dir)) !== "service-usage" || !receiptName.test(basename(receipt)) ||
      cents(receipt.replace(/\.receipt$/, ".reserve")) !== pay) throw new Error("Missing wallet reservation.");
  const ledger = dirname(claim.round);
  const own = basename(claim.round);
  if (!isAbsolute(claim.round) || basename(dirname(ledger)) !== "model-spend" ||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}-[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(basename(ledger)) ||
      !/^(?:-1|[0-2])$/.test(own) || !statSync(claim.round).isFile()) throw new Error("Missing wallet claim round.");
  const admission = JSON.parse(readFileSync(join(ledger,"admission"),"utf8"));
  if (admission.executor !== executor || !Number.isSafeInteger(admission.budget) || admission.budget <= 0 ||
      cents(claim.round) !== pay) throw new Error("Invalid claim admission.");
  const durableHeld = readdirSync(ledger).filter(name => /^(?:-1|[0-2])$/.test(name))
    .reduce((sum,name) => sum + cents(join(ledger,name)),0);
  if (durableHeld > admission.budget) throw new Error("The claim has no further allowance.");
  function syncDir(folder: string) {
    const fd = openSync(folder, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
  function replace(file: string, data: object) {
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, file);
      syncDir(dirname(file));
    } finally { rmSync(temp, { force: true }); }
  }
  // Two rounds cannot both spend the same balance. A killed owner leaves the claim closed.
  const lock = join(ledger, ".agent-active");
  writeFileSync(lock, "", { flag: "wx", mode: 0o600, flush: true });
  const close = () => { rmSync(lock); syncDir(ledger); };
  try {
    const prior = { tokens: 0, calls: 0 };
    for (const name of readdirSync(ledger).filter(name => /^(?:-1|[0-2])$/.test(name) && name !== own)) {
      // Missing legacy counters mean unknown use. Do not replenish the claim.
      const used = JSON.parse(readFileSync(join(ledger, name + ".counts"), "utf8"));
      if (![used.tokens, used.calls].every(n => Number.isSafeInteger(n) && n >= 0))
        throw new Error("Unknown model usage.");
      prior.tokens += used.tokens;
      prior.calls += used.calls;
    }
    const usage = claim.round + ".usage";
    const counts = claim.round + ".counts";
    let previous: { tokens: number; calls: number; costUsd: number; nextOutputTokens?: number } = {tokens:0,calls:0,costUsd:0};
    if (resume) {
      const old = JSON.parse(readFileSync(usage,"utf8"));
      previous = {...JSON.parse(readFileSync(counts,"utf8")),costUsd:old.costUsd,nextOutputTokens:old.nextOutputTokens};
      if ((executor === "core" && (old.modelDispatchesAccounted !== true || old.reservedCents !== pay)) ||
          ![previous.tokens,previous.calls].every(n=>Number.isSafeInteger(n) && n>=0) ||
          !Number.isFinite(previous.costUsd) || previous.costUsd < 0 || remainingModelCents(pay, previous.costUsd) <= 0)
        throw new Error("The previous room cost is unknown or exhausted.");
    } else {
      try { writeFileSync(usage, JSON.stringify({reservedCents:pay,costUsd:0}), {flag:"wx",mode:0o600,flush:true}); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const initial = JSON.parse(readFileSync(usage,"utf8"));
        if (initial.reservedCents !== pay || initial.costUsd !== 0) throw new Error("The round already ran.");
      }
      syncDir(ledger);
      writeFileSync(receipt, JSON.stringify({ costUsd: 0 }), { flag: "wx", mode: 0o600, flush: true });
      syncDir(dir);
      writeFileSync(counts, JSON.stringify({tokens: 0, calls: 0}), {flag: "wx", mode: 0o600, flush: true});
      syncDir(ledger);
    }
    // Only prefix lengths survive a revision. No provider text or token enters the ledger.
    const reflection = {
      read(tag: string) {
        try { return JSON.parse(readFileSync(join(ledger,".reflection-" + tag),"utf8")) as number[][]; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return undefined; }
      },
      save(tag: string, offsets: number[][]) { replace(join(ledger,".reflection-" + tag),offsets); },
    };
    const meter = {tokens:prior.tokens+previous.tokens,calls:prior.calls+previous.calls,previousUsd:previous.costUsd,nextOutputTokens:previous.nextOutputTokens,reflection, record(tokens: number, calls: number) {
      replace(counts, { tokens: tokens - prior.tokens, calls: calls - prior.calls });
    } };
    return Object.assign((costUsd: number | null, accounting?: { modelDispatchesAccounted: true; nextOutputTokens?: number | undefined }) => {
      const totalUsd = costUsd === null ? null : previous.costUsd + costUsd;
      replace(usage, { reservedCents: pay, costUsd: totalUsd, ...(totalUsd !== null && accounting) });
      replace(receipt,{costUsd:totalUsd});
    }, {meter,close});
  } catch (error) { close(); throw error; }
}
