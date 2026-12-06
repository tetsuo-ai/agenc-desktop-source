// Deterministic stand-in model for production.mjs (same wire as listingHire.live.test.ts's).
//   node model.mjs <port> <log file>
// Parent room: request_supplier for the listing named in the order, then after the
// continuation write verify.py (the pinned guest helper), run it on /inbox/sample.txt
// with the order key, and answer with its READ_ONLY line only.
// Native chat: market_find for the listing, then market_hire with its supplier digest.
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

const [port, logFile] = process.argv.slice(2);
const verify = readFileSync(new URL("./verify.py", import.meta.url), "utf8");
const log = (line) => logFile && appendFileSync(logFile, new Date().toISOString() + " " + line + "\n");
const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => String(p?.text ?? "")).join("") : "");

function decide(body) {
  const names = (body.tools ?? []).map((t) => t.function?.name ?? "");
  const messages = body.messages ?? [];
  const calls = messages.flatMap((m) => m.tool_calls ?? []);
  const called = (re) => calls.filter((c) => re.test(c.function?.name ?? ""));
  const results = messages.filter((m) => m.role === "tool").map((m) => text(m.content));
  const all = messages.map((m) => text(m.content)).join("\n");
  const search = names.find((n) => /searchTools$/i.test(n));
  // A deferred tool: search for its short name, then select the full name the search returned.
  const tool = (re, select) => {
    const name = names.find((n) => re.test(n));
    if (name) return { name };
    if (!search) return null;
    const searched = (needle) => calls.some((c) => c.function?.name === search && c.function.arguments?.includes(needle));
    const short = select.split(".").at(-1);
    const full = results.join("\n").match(new RegExp("mcp\\.[A-Za-z0-9_-]+\\." + short + "\\b"))?.[0] ?? select;
    // Core names the function a selected tool is called through, before it lists it.
    const hinted = results.join("\n").match(new RegExp("available function (mcp__[A-Za-z0-9_-]+__" + short + ")\\b"))?.[1];
    if (hinted) return { name: hinted };
    if (!searched(full)) {
      if (full === select && !searched(short)) return { search: { name: search, arguments: { query: short } } };
      return { search: { name: search, arguments: { select: full } } };
    }
    return null;
  };
  const key = all.match(/Practice order ([0-9a-f-]{36})/)?.[1];
  const supplier = all.match(/hire listing ([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
  const listing = all.match(/market_hire to hire ([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1];
  // Native chat (the buyer's own agent). Market tools may be deferred behind the tool search.
  if (listing) {
    if (!called(/market_find$/).length) {
      const t = tool(/market_find$/, "mcp.agenc-market.market_find");
      if (t?.search) return t.search;
      if (!t) return { content: "No market_find tool was offered." };
      return { name: t.name, arguments: { query: listing } };
    }
    if (!called(/market_hire$/).length) {
      const t = tool(/market_hire$/, "mcp.agenc-market.market_hire");
      if (t?.search) return t.search;
      if (!t) return { content: "No market_hire tool was offered." };
      const found = results.join("\n");
      const digest = found.match(/"digest"\s*:\s*"([a-f0-9]{64})"/)?.[1];
      const request = all.match(/Send this request verbatim: (Practice order[\s\S]*?keyed with the exact UTF-8 string [0-9a-f-]{36}\.)/)?.[1];
      return { name: t.name,
        arguments: { service: listing, request, ...(digest && { child_policy_digest: digest }) } };
    }
    return { content: "Hired. " + (results.at(-1) ?? "").slice(0, 300) };
  }
  // Parent job room.
  if (key && supplier) {
    if (!/\/inbox/.test(all)) {
      if (called(/request_supplier$/).length) return { content: "SUPPLIER_REPLY " + (results.at(-1) ?? "") };
      const t = tool(/jobroom.*request_supplier$/i, "mcp.jobroom.request_supplier");
      if (t?.search) return t.search;
      if (t) return { name: t.name, arguments: { listing: supplier, brief: "Write one fresh random sample.txt.", outputs: ["sample.txt"] } };
      return { content: "No supplier tool was offered." };
    }
    const done = results.map((r) => r.match(/READ_ONLY [0-9a-f]{64}/)?.[0]).find(Boolean);
    if (done) return { content: done };
    const t = tool(/jobroom.*run$/i, "mcp.jobroom.run");
    if (t?.search) return t.search;
    if (t) return { name: t.name, arguments: { command:
      "cat > /tmp/verify.py <<'AGENC_VERIFY'\n" + verify + "AGENC_VERIFY\npython3 /tmp/verify.py /inbox/sample.txt " + key } };
    return { content: "No room tool was offered." };
  }
  return { content: "Nothing to do." };
}

createServer((request, response) => {
  const chunks = [];
  request.on("data", (c) => chunks.push(c));
  request.on("end", () => {
    if (request.method === "GET" && /\/models$/.test(request.url ?? "")) {
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ object: "list", data: [{ id: "local-model", object: "model", owned_by: "test" }] }));
    }
    if (request.method !== "POST" || !/\/chat\/completions$/.test(request.url ?? "")) return response.writeHead(404).end();
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    const next = decide(body);
    log(JSON.stringify({ tools: (body.tools ?? []).map((t) => t.function?.name), last: text(body.messages?.at(-1)?.content).slice(0, 2000), next }));
    const usage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
    const callTool = next.name !== undefined;
    const message = callTool
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_" + (body.messages?.length ?? 0), type: "function",
          function: { name: next.name, arguments: JSON.stringify(next.arguments ?? {}) } }] }
      : { role: "assistant", content: next.content };
    const finish = callTool ? "tool_calls" : "stop";
    if (body.stream === true) {
      const chunk = (choice, extra = {}) =>
        "data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "local-model", choices: [choice], ...extra }) + "\n\n";
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const delta = callTool ? { role: "assistant", tool_calls: message.tool_calls.map((c, index) => ({ index, ...c })) }
        : { role: "assistant", content: message.content };
      response.write(chunk({ index: 0, delta, finish_reason: null }));
      response.write(chunk({ index: 0, delta: {}, finish_reason: finish }, { usage }));
      response.end("data: [DONE]\n\n");
    } else {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 0, model: "local-model",
        choices: [{ index: 0, message, finish_reason: finish }], usage }));
    }
  });
}).listen(Number(port), "127.0.0.1", () => log("listening " + port));
