// A stub of the wallet service for the delegation e2e: the same command line, secrets on stdin, "ready" line and socket
// protocol as the real service, with practice money, one agent and nothing else. It holds no key and moves no money.
//   AGENC_WALLET_SERVICE=<this file>  (kind "checkout", so practice money is allowed)
//   STUB_WALLET_BUDGET_CENTS=<n>      the agent's daily budget (0: it asks every time)
"use strict";
const net = require("node:net");
const fs = require("node:fs");
const args = process.argv.slice(2);
const socketPath = args[args.indexOf("--socket") + 1];
const network = args[args.indexOf("--network") + 1] || "sandbox";
const budgetCents = Number(process.env.STUB_WALLET_BUDGET_CENTS || "0");
const money = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
const agents = [];
function agentView(id, name, scope) {
  return { id, name, scope, budgetCents, address: "Stub111111111111111111111111111111111111111", balance: money(budgetCents), held: money(0),
    spent: money(0), earned: money(0), policy: { askAboveCents: budgetCents, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
    earn: { enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 0, setAside: money(0), offer: null, offerCost: null },
    createdAt: Date.now() };
}
agents.push(agentView("agent_stub_1", "Agent 1", null));
function overview() {
  return { network, main: { address: "StubMain11111111111111111111111111111111111", balance: money(1000) }, held: money(0), agents,
    solUsd: 150, pendingApprovals: 0, offline: false, earning: "open", backup: { at: null, upToDate: false } };
}
function handle(method, params) {
  switch (method) {
    case "overview": return overview();
    case "agents.create": { const a = agentView(`agent_stub_${agents.length + 1}`, params?.name || `Agent ${agents.length + 1}`, params?.scope ?? null); agents.push(a); return a; }
    case "approvals.list": return { approvals: [] };
    case "jobs.list": return { jobs: [] };
    case "activity.list": return { activity: [] };
    case "market.find": return { services: [], total: 0, networkFee: money(1) };
    default: { const e = new Error(`The stub wallet does not do ${method}.`); e.code = "NOT_AVAILABLE"; throw e; }
  }
}
let ownerToken = null;
let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk.toString("utf8");
  const nl = input.indexOf("\n");
  if (ownerToken !== null || nl < 0) return;
  ownerToken = JSON.parse(input.slice(0, nl)).ownerToken;
  try { fs.unlinkSync(socketPath); } catch {}
  const server = net.createServer((socket) => {
    let hello = null;
    let buffer = "";
    socket.on("data", (data) => {
      buffer += data.toString("utf8");
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        let message; try { message = JSON.parse(line); } catch { socket.destroy(); return; }
        if (hello === null) {
          if (message.token !== ownerToken) { socket.write(JSON.stringify({ hello: 1, ok: false, error: "bad token" }) + "\n"); socket.end(); return; }
          hello = message;
          socket.write(JSON.stringify({ hello: 1, ok: true, role: message.actAs ? "agent" : "owner", agentId: message.actAs ?? null }) + "\n");
          continue;
        }
        try { socket.write(JSON.stringify({ id: message.id, ok: true, result: handle(message.method, message.params) }) + "\n"); }
        catch (error) { socket.write(JSON.stringify({ id: message.id, ok: false, error: { code: error.code || "INTERNAL", message: error.message } }) + "\n"); }
      }
    });
    socket.on("error", () => {});
  });
  server.listen(socketPath, () => { fs.chmodSync(socketPath, 0o600); process.stdout.write(JSON.stringify({ ready: true }) + "\n"); });
});
// The host keeps the pipe open; the service stops when it closes.
process.stdin.on("end", () => process.exit(0));
