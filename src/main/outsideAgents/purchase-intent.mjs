// Installed beside the stdio bridge. The journal belongs to the trusted broker
// profile. Never accept its path or authenticated scope from tool arguments.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
// Any RFC 9562 version, as the advertised schema takes. Compared in lower case, so one ID never names two operations.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function read(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Publish a complete immutable record. Two independently started bridges can
// race here. Only one inode wins, and both callers subsequently read its ID.
function keep(directory, name, value) {
  const file = join(directory, name);
  const existing = read(file);
  if (existing) return existing;
  const tmp = join(directory, randomUUID() + ".tmp");
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try {
    try { linkSync(tmp, file); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (process.platform !== "win32") {
      const parent = openSync(directory, "r");
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
    return read(file);
  } finally { unlinkSync(tmp); }
}

// A service change with no ID is named by its exact terms: the same change
// asked again is the same operation, and a different one never meets it.
// Unlike a hire, no service change moves money without its own card in Market.
// The slot gets a new ID only when the trusted caller's own record (`ended`)
// says its operation is over with nothing sent: declined, lapsed or refused.
// One that waits, went out or settled keeps its ID and is answered from it.
function anonymousChange(directory, binding, ended) {
  const file = join(directory, "terms-" + binding);
  const id = keep(directory, "terms-" + binding, { id: randomUUID() }).id;
  if (!UUID.test(id)) throw new Error("The purchase journal could not be read.");
  if (ended?.(id) !== true) return id;
  const next = randomUUID();
  const tmp = join(directory, randomUUID() + ".tmp");
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify({ id: next }));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  try { renameSync(tmp, file); }
  catch (error) { try { unlinkSync(tmp); } catch { /* gone */ } throw error; }
  return next;
}

export function purchaseIntent({ directory, scope, method, terms, operationId, ended }) {
  if (!["market_hire", "market_post", "market_offer"].includes(method) ||
      !["installation", "project", "network", "payer"].every(key => typeof scope?.[key] === "string" && scope[key].length))
    throw new Error("A purchase needs an authenticated installation, project, network and payer.");
  if (typeof operationId === "string") operationId = operationId.toLowerCase();
  if (operationId !== undefined && !UUID.test(operationId)) throw new Error("Invalid operation ID. Send a UUID, for example 3f2b8c1e-5d47-4a90-8e21-6b7c9d0a1f34, or leave operation_id out.");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const binding = digest([scope, method, terms]);
  // A hire or a posted request: one anonymous slot per payer and method. A reworded retry without its ID
  // must never silently become a second paid order.
  // A separately intended identical order supplies a fresh, stable UUID.
  const id = operationId ?? (method === "market_offer" ? anonymousChange(directory, binding, ended)
    : keep(directory, "first-" + digest([scope, method]), { id: randomUUID() }).id);
  if (!UUID.test(id)) throw new Error("The purchase journal could not be read.");
  const saved = keep(directory, "id-" + id, { id, binding });
  if (saved.id !== id || saved.binding !== binding) {
    throw Object.assign(new Error(`Operation ${id} belongs to different terms or a different payer. A separate purchase needs a fresh operation ID.`), { operationId: id, code: "OPERATION_REUSED" });
  }
  return id;
}

export async function forwardPurchaseIntent(input) {
  const operationId = purchaseIntent(input);
  try {
    const existing = await input.lookup(operationId);
    if (existing === undefined) throw new Error("The wallet did not answer the operation lookup.");
    const outcome = existing === null ? await input.dispatch(operationId) : existing;
    return { operationId, outcome };
  } catch (cause) {
    throw Object.assign(new Error(`Check operation ${operationId} for its wallet outcome.`, { cause }), { operationId });
  }
}

// A purchase ID names the chat operation; a funding quote names the wallet
// operation. Bind them before earn.offer leaves the owner-approved card.
export function bindSellerQuote(input, seller, quoteId) {
  if (input.method !== "market_offer" || typeof input.operationId !== "string" || !UUID.test(input.operationId.toLowerCase()) ||
      typeof seller !== "string" || !seller || typeof quoteId !== "string" || !quoteId)
    throw new Error("A seller payment needs an operation, seller and funding quote.");
  const id = purchaseIntent(input);
  const saved = keep(input.directory, "seller-" + id, { operationId: id, network: input.scope.network, seller, quoteId });
  if (saved.network !== input.scope.network || saved.seller !== seller || saved.quoteId !== quoteId || saved.operationId !== id)
    throw new Error("This seller operation already has a funding quote. Check its wallet receipt.");
  return saved;
}

export function sellerQuoteBinding(input) {
  if (input.method !== "market_offer" || typeof input.operationId !== "string" || !UUID.test(input.operationId.toLowerCase())) throw new Error("Invalid seller operation.");
  const id = purchaseIntent(input);
  const saved = read(join(input.directory, "seller-" + id));
  if (saved && (saved.operationId !== id || saved.network !== input.scope.network || !saved.seller || !saved.quoteId))
    throw new Error("The seller payment record could not be verified.");
  return saved;
}
