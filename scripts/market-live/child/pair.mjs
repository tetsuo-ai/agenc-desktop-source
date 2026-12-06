// Pair a practice outside client and give the buyers a daily allowance (fixture only).
//   node pair.mjs <renderer ws url> <out json>   (writes profile and code)
import { writeFileSync } from "node:fs";
const [url, out] = process.argv.slice(2);
const socket = new WebSocket(url);
await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
let next = 0;
const waiting = new Map();
socket.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
async function evaluate(expression) {
  const id = ++next;
  socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((ok) => waiting.set(id, ok));
  if (m.result.exceptionDetails) throw Error(JSON.stringify(m.result.exceptionDetails));
  return m.result.result.value;
}
async function call(method, params) {
  const r = await evaluate(`window.agenc.marketCall(${JSON.stringify(method)},${JSON.stringify(params)})`);
  if (!r.ok) throw Error(method + ": " + JSON.stringify(r.error));
  return r.result;
}
const pair = await evaluate(`window.agenc.marketPair({label:"Practice client",project:"supplier test",access:"trade"})`);
const profile = pair.config.args[pair.config.args.indexOf("--paired") + 1];
const { agents } = await call("overview", {});
// Every buyer (chat assistant, outside client) may spend a parent's price without the owner.
for (const agent of agents) await call("agents.setBudget", { agentId: agent.id, perDayCents: 5000 });
writeFileSync(out, JSON.stringify({ profile, code: pair.code, agents: agents.map((a) => [a.id, a.name]) }, null, 1));
console.log(profile);
process.exit(0);
