// Run with Node 26 on the merged build. All three Desktop targets must share one isolated LiteSVM
// market: use sandbox agents on the same wallet service or peers backed by the same practice chain.
// Arguments: buyer Market renderer ws URL, buyer chat renderer ws URL, parent seller renderer ws URL,
// sandbox pairing profile, parent listing PDA, parent listing display name, supplier listing PDA,
// exact parent button label (e.g. "Hire for $0.50"), maximum child debit in lamports.
// Env: AGENC_MARKET_PAIR_CODE, the code the pairing profile came with (first attach only).
// The practice fixture beside this file seeds it (fixture.sh, setup.mjs, model.mjs): a rehearsed
// supplier service (sample.py writes a fresh sample.txt, its only output) and a parent that is an
// ordinary Core seller with a supplier policy naming it. A rehearsed (pinned) service runs no model
// and is never offered request_supplier, so the parent cannot be one. The parent's model asks for
// the supplier, and after its room resumes writes verify.py and runs it on the read-only
// /inbox/sample.txt, returning the guest's HMAC of those bytes. Every origin agrees to the parent's
// supplier terms: chat and outside agents repeat the supplier digest market_find shows, the Market
// panel ticks "Allow these supplier terms for this hire". Use a local deterministic model and the
// production VM. No injected room host, grant, queue, worker or continuation. Missing integration
// fails the test.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [marketUrl, chatUrl, sellerUrl, profile, listing, serviceName, supplier, label, cap] =
  process.argv.slice(2);
assert(
  cap && /^\d+$/.test(cap),
  "Supply the isolated practice fixture described at the top of production.mjs",
);
assert.match(label, /^Hire for \$\d+\.\d\d$/);
for (const id of [listing, supplier]) assert.match(id, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
assert.notEqual(listing, supplier);

async function renderer(url) {
  const local = new URL(url);
  assert.equal(local.protocol, "ws:");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(local.hostname));
  const socket = new WebSocket(local);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const { id, error, result } = JSON.parse(data);
    const reply = waiting.get(id);
    if (reply) {
      waiting.delete(id);
      error ? reply.reject(Error(error.message)) : reply.resolve(result);
    }
  };
  socket.onclose = () => {
    for (const reply of waiting.values()) reply.reject(Error("Desktop closed"));
  };
  async function evaluate(expression) {
    const id = ++next;
    const response = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    socket.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
    const { result, exceptionDetails } = await response;
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text);
    return result.value;
  }
  async function call(method, params) {
    const reply = await evaluate(
      "window.agenc.marketCall(" + JSON.stringify(method) + "," + JSON.stringify(params) + ")",
    );
    if (!reply.ok) throw Object.assign(Error(reply.error.message), { code: reply.error.code });
    return reply.result;
  }
  async function type(selector, value) {
    await poll(selector, () =>
      evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return false;
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,"value").set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event("input",{bubbles:true})); return true;
    })()`),
    );
  }
  async function click(selector, label, ancestorText, startsWith = false) {
    await poll(label || selector, () =>
      evaluate(`(() => {
      const buttons = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(b =>
        b.offsetWidth && !b.disabled && (!${JSON.stringify(label)} || b.innerText.trim() === ${JSON.stringify(label)} || (${startsWith} && b.innerText.trim().startsWith(${JSON.stringify(label)}))) &&
        (!${JSON.stringify(ancestorText)} || b.closest(".market-service")?.querySelector("strong")?.innerText === ${JSON.stringify(ancestorText)}));
      if (buttons.length !== 1) return false;
      buttons[0].click(); return true;
    })()`),
    );
  }
  async function tick(selector, label) {
    await poll(label, () =>
      evaluate(`(() => {
      const boxes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(l =>
        l.offsetWidth && l.innerText.trim() === ${JSON.stringify(label)}).map(l => l.querySelector("input[type=checkbox]"));
      if (boxes.length !== 1 || !boxes[0] || boxes[0].disabled) return false;
      if (!boxes[0].checked) boxes[0].click();
      return boxes[0].checked;
    })()`),
    );
  }
  async function visible(selector) {
    return evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(e => e.offsetWidth)`);
  }
  // The owner allows the chat's Market tool calls (Ask mode), as a person would in the chat.
  async function allowChatTools() {
    return evaluate(`[...document.querySelectorAll("button")].filter(b => b.offsetWidth && !b.disabled &&
      b.innerText.trim() === "Allow for this chat").map(b => (b.click(), 1)).length`);
  }
  // The sidebar entry carries a count badge after its name ("Market\n2").
  async function openMarket() {
    await poll("Market in the sidebar", () =>
      evaluate(`(() => {
      const items = [...document.querySelectorAll(".side-primary-item")].filter(b => b.offsetWidth &&
        b.innerText.trim().split("\\n")[0].trim() === "Market");
      if (items.length !== 1) return false;
      items[0].click(); return true;
    })()`),
    );
  }
  return { call, click, tick, type, visible, allowChatTools, openMarket, close: () => socket.close() };
}

async function poll(description, read, timeout = 120_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await delay(350);
  }
  throw Error("Timed out waiting for " + description);
}

const renderers = [];
const outside = new Client({ name: "supplier-practice", version: "1" });
async function external(name, args) {
  const result = await outside.callTool({ name, arguments: args });
  assert.equal(!!result.isError, false, JSON.stringify(result.content));
  return JSON.parse(result.content[0].text);
}
try {
  for (const url of [marketUrl, chatUrl, sellerUrl]) {
    const page = await renderer(url);
    renderers.push(page);
    assert.equal((await page.call("overview", {})).network, "sandbox");
  }
  const [market, chat, seller] = renderers;
  await outside.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("../../../src/main/outsideAgents/market-bridge.mjs", import.meta.url)),
        "--paired",
        profile,
      ],
      env: {
        ...getDefaultEnvironment(),
        ...(process.env.AGENC_MARKET_PAIR_CODE && { AGENC_MARKET_PAIR_CODE: process.env.AGENC_MARKET_PAIR_CODE }),
      },
    }),
  );
  assert.equal((await external("market_connection", { action: "info" })).network, "sandbox");
  const seen = new Set(),
    files = new Set();
  for (const origin of ["chat", "outside", "Market"]) {
    const key = randomUUID();
    const order = `Practice order ${key}. Use request_supplier to hire listing ${supplier} for a fresh sample.txt.
After your room resumes, run the rehearsed verify.py on the mounted sample.txt and this order key. It checks read-only access.
Return only READ_ONLY followed by the lowercase hex HMAC-SHA256 of its bytes, keyed with the exact UTF-8 string ${key}.`;
    if (origin === "chat") {
      await chat.type(
        ".composer textarea",
        "Use market_hire to hire " + listing + " now. Send this request verbatim: " + order,
      );
      await chat.click(".composer .send-btn", "");
    } else if (origin === "outside") {
      const found = await external("market_find", { query: serviceName });
      const terms = found.services.find((s) => s.id === listing)?.supplier;
      assert.ok(terms && terms.allowed_listings.includes(supplier), "market_find shows the parent's supplier terms");
      await external("market_hire", {
        service: listing,
        request: order,
        child_policy_digest: terms.digest,
        max_price_usd: Number(label.split("$")[1]),
        operation_id: key,
      });
    } else {
      if (!(await market.visible(".market-nav"))) await market.openMarket();
      await market.click(".market-nav button", "Hire");
      await market.type(".market-search input", serviceName);
      await market.click('.market-service:has(button[title="' + listing + '"]) button', "Hire", serviceName);
      await market.type(".market-hire-form textarea", order);
      await market.tick(".market-hire-form label", "Allow these supplier terms for this hire");
      // rt16-b 5: the button names what moves now ("Hire for $2.90 in all"), not the price alone.
      await market.click(".market-hire-form button", "Hire for $", undefined, true);
    }
    const parent = await poll(origin + " funded parent", async () => {
      if (origin === "chat") await chat.allowChatTools();
      // A hire that carries supplier terms always waits for the owner (wallet `#hire`: no
      // autonomous admission). The owner approves the card for this order, as Market does.
      if (origin !== "Market") {
        const { approvals } = await market.call("approvals.list", {});
        const card = approvals.find((a) => a.kind === "hire" && a.request.includes(key));
        if (card) await market.call("approvals.decide", { approvalId: card.id, approve: true });
      }
      const { jobs } = await market.call("jobs.list", { role: "buying", limit: 50 });
      const matches = jobs.filter((j) => j.request.includes(key) && j.listing === listing);
      assert.ok(matches.length <= 1, "Duplicate parent purchase");
      return matches[0]?.task && matches[0];
    });
    const timeline = () => seller.call("child.timeline", { parentTask: parent.task });
    const proposal = await poll("proposal from the live parent room", async () => {
      try {
        return await timeline();
      } catch (e) {
        if (e.code !== "NOT_FOUND") throw e;
      }
    });
    assert.equal(proposal.phase, "approval");
    assert.equal(proposal.request.listing, supplier);
    assert.ok(BigInt(proposal.maxDebit.lamports) <= BigInt(cap));
    const reservation = async () =>
      (await seller.call("jobs.get", { jobId: proposal.parent.jobId })).job.modelUsage;
    const child = await seller.call("child.decide", {
      parentTask: parent.task,
      quoteId: proposal.quote.id,
      approve: true,
    });
    const imported = await poll(
      "verified supplier import",
      async () => {
        const v = await timeline();
        assert.equal(v.purchaseKey, proposal.purchaseKey);
        return v.importReceipt && v;
      },
      300_000,
    );
    assert.match(imported.importReceipt, /^[a-f0-9]{64}$/);
    assert.ok(imported.child.fundingSignature);
    for (const task of [parent.task, imported.child.task]) {
      assert.ok(task && !seen.has(task), "Each escrow has a distinct task");
      seen.add(task);
    }
    const result = await poll(
      "actual resumed parent submission",
      async () => {
        const { job } = await market.call("jobs.get", { jobId: parent.id });
        if (job.status === "delivered" || job.status === "paid")
          return (await market.call("jobs.delivery", { jobId: parent.id })).result;
      },
      300_000,
    );
    // Read independently only after the real worker has already returned its result.
    const { result: delivery } = await seller.call("jobs.delivery", { jobId: child.child.jobId });
    assert.ok(delivery.verified && result.verified);
    const sample = delivery.files.find((f) => f.name === "sample.txt");
    assert.ok(sample && !files.has(sample.sha256), "Each supplier hire must create fresh content");
    files.add(sample.sha256);
    const { file } = await seller.call("jobs.file", { jobId: child.child.jobId, sha256: sample.sha256 });
    const bytes = Buffer.from(file.base64, "base64");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sample.sha256);
    assert.equal(result.text.trim(), "READ_ONLY " + createHmac("sha256", key).update(bytes).digest("hex"));
    const replay = await seller.call("child.decide", {
      parentTask: parent.task,
      quoteId: proposal.quote.id,
      approve: true,
    });
    assert.equal(replay.child.task, imported.child.task);
    assert.equal(replay.importReceipt, imported.importReceipt);
    // C exposes the usage receipt on the submitted working job.
    const budget = await poll("completed parent model reservation", reservation);
    assert.equal(budget.runs, 1, "Resuming must reuse the original model reservation");
    assert.ok(budget.reservedCents > 0);
    process.stdout.write(JSON.stringify({ origin, parentTask: parent.task, childTask: imported.child.task,
      childFunding: imported.child.fundingSignature, importReceipt: imported.importReceipt, sampleSha256: sample.sha256,
      result: result.text.trim(), modelRuns: budget.runs, reservedCents: budget.reservedCents }) + "\n");
    process.stdout.write(origin + " returned verified supplier bytes through its resumed parent job.\n");
  }
  process.stdout.write(`All origins passed: ${seen.size} distinct escrows, ${files.size} fresh supplier files.\n`);
} finally {
  await outside.close();
  for (const page of renderers) page.close();
}
