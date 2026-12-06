// Seed the practice fixture for production.mjs in a running fixture Desktop (fixture.sh).
//   node setup.mjs <renderer ws url> <out json>
// Supplier: rehearsed sample.py -> sample.txt. Parent: a Core seller in the job room with
// a supplier policy naming the supplier listing (a rehearsed bundle runs no model and gets
// no request_supplier, so the parent cannot be a rehearsed service: see agents/g1.md).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [url, out] = process.argv.slice(2);
const socket = new WebSocket(url);
await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
let next = 0;
const waiting = new Map();
socket.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  const w = waiting.get(m.id);
  if (w) { waiting.delete(m.id); w(m); }
};
async function evaluate(expression) {
  const id = ++next;
  socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((ok) => waiting.set(id, ok));
  assert.ok(!m.result.exceptionDetails, JSON.stringify(m.result.exceptionDetails));
  return m.result.result.value;
}
async function call(method, params) {
  const r = await evaluate(`window.agenc.marketCall(${JSON.stringify(method)},${JSON.stringify(params)})`);
  if (!r.ok) throw Error(method + ": " + JSON.stringify(r.error));
  return r.result;
}
const say = (s) => process.stdout.write(new Date().toISOString().slice(11, 19) + " " + s + "\n");

// Chats start without a project folder (Core gets its own empty workspace), as a new person's would.
if (await evaluate(`localStorage.getItem("agenc-desktop:default-project-mode")`) !== "none") {
  await evaluate(`localStorage.setItem("agenc-desktop:default-project-mode","none")`);
  await evaluate(`location.reload()`).catch(() => {});
  await new Promise((ok) => setTimeout(ok, 3000));
  for (let i = 0; i < 60 && !(await evaluate(`!!window.agenc?.marketCall`).catch(() => false)); i++) await new Promise((ok) => setTimeout(ok, 500));
}
const overview = await call("overview", {});
assert.equal(overview.network, "sandbox");
const buyer = overview.agents[0];
const supplierAgent = await call("agents.create", { name: "Supplier" });
const parentAgent = await call("agents.create", { name: "Parent" });
say("agents " + [buyer.id, supplierAgent.id, parentAgent.id].join(" "));

const sample = readFileSync(new URL("./sample.py", import.meta.url)).toString("base64");
const rehearsal = await evaluate(`(async()=>{const b=Uint8Array.from(atob(${JSON.stringify(sample)}),c=>c.charCodeAt(0));
  return await window.agenc.marketRehearse(${JSON.stringify(supplierAgent.id)},{files:[{name:"sample.py",bytes:b}],entry:"sample.py",outputs:["sample.txt"],seconds:60,referenceFiles:false},"Practice rehearsal")})()`);
assert.deepEqual(rehearsal.files.map((f) => f.name), ["sample.txt"]);
say("supplier rehearsed " + rehearsal.pin.digest);

async function offer(agentId, input) {
  const first = await call("earn.quote", { agentId, offer: input });
  if (BigInt(first.fromMain.lamports) > 0n) await call("earn.approveFunding", { quoteId: first.quoteId });
  const quote = BigInt(first.fromMain.lamports) > 0n ? await call("earn.quote", { agentId, offer: input }) : first;
  const view = await call("earn.offer", { agentId, offer: input, fundingQuoteId: quote.quoteId });
  for (let i = 0; i < 600; i++) {
    const agent = (await call("overview", {})).agents.find((a) => a.id === agentId);
    const live = agent.earn.offers.find((o) => o.name === input.name && o.status === "live");
    if (live) return live;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  throw Error("never live: " + JSON.stringify(view.earn.offers));
}
const supplierOffer = await offer(supplierAgent.id, {
  enableEarns: true, name: "Fresh sample", summary: "Returns one fresh random sample.txt file.",
  price: { usdCents: 20 }, terms: { servicePin: rehearsal.pin, outputs: ["sample.txt"], maxOpenJobs: 5, deliverySecs: 600 },
});
say("supplier live " + supplierOffer.listing);
const policy = { allowedListings: [supplierOffer.listing], maxDebitLamports: "30000000",
  returnBeforeSecs: 240, reviewWindowSecs: 600, sharing: "public-brief" };
const parentOffer = await offer(parentAgent.id, {
  enableEarns: true, name: "Sample checker", summary: "Hires a fresh sample and returns a keyed check of it.",
  price: { usdCents: 50 }, terms: { childPolicy: policy, modelCapCents: 10, maxOpenJobs: 5 },
});
say("parent live " + parentOffer.listing);
await call("child.policy", { sellerAgentId: parentAgent.id, listing: parentOffer.listing, policy });
// The parent pays its supplier from its own daily allowance (child-hire.ts `room`).
await call("agents.setBudget", { agentId: parentAgent.id, perDayCents: 5000 });
// Its own wallet pays each supplier hire (price, rent and deposit, about $2.40 each in practice):
// fund it for all three origins, or the second request_supplier is refused.
await call("agents.fund", { agentId: parentAgent.id, amount: { usdCents: 1500 } });
say("parent supplier policy saved");
writeFileSync(out, JSON.stringify({ buyer: buyer.id, supplierAgent: supplierAgent.id, parentAgent: parentAgent.id,
  supplier: supplierOffer.listing, parent: parentOffer.listing, parentName: parentOffer.name,
  label: "Hire for $" + (parentOffer.price.usdCents / 100).toFixed(2), cap: policy.maxDebitLamports }, null, 1));
socket.close();
process.exit(0);
