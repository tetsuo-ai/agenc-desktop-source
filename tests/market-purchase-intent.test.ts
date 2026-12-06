import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { bindSellerQuote, sellerQuoteBinding, forwardPurchaseIntent, purchaseIntent } from "../src/main/outsideAgents/purchase-intent.mjs";
import { lookupSellerPayment, recoverSellerPayment } from "../src/main/market/sellerOperation";

it("recovers the original order on reconnect, refusing changed terms, while distinct intentional orders stay distinct", async () => {
  const directory = mkdtempSync(join(tmpdir(), "purchase-"));
  const scope = { installation: "install", project: "project", network: "sandbox", payer: "seller" };
  const input = { directory, scope, method: "market_offer", terms: { name: "Draw", price: 20 } };
  const id = purchaseIntent(input), receipt = { id, listingId: "actual", signature: "funded" };
  let attempts = 0;
  const options = { ...input, lookup: async () => attempts ? receipt : null,
    dispatch: async () => { attempts++; throw new Error("Reply lost"); } };
  await expect(forwardPurchaseIntent(options)).rejects.toMatchObject({ operationId: id });
  expect(await forwardPurchaseIntent(options)).toEqual({ operationId: id, outcome: receipt });
  expect(attempts).toBe(1);
  // A service change with no ID is named by its terms: other terms are another operation, never a collision.
  const other = purchaseIntent({ ...input, terms: { name: "Draw", price: 400 } });
  expect(other).not.toBe(id);
  expect(purchaseIntent({ ...input, terms: { price: 400, name: "Draw" } })).toBe(other);
  // An ID given for other terms is still refused.
  expect(() => purchaseIntent({ ...input, operationId: id, terms: { name: "Draw", price: 400 } })).toThrow(/terms/);
  expect(() => purchaseIntent({ ...input, operationId: id, scope: { ...scope, payer: "other" } })).toThrow(/payer/);
  expect(purchaseIntent({ ...input, operationId: randomUUID() })).not.toBe(id);
  await expect(forwardPurchaseIntent({ ...options, lookup: async () => { throw new Error("Offline"); } })).rejects.toThrow(id);
  expect(attempts).toBe(1);
  const named = { ...input, operationId: id };
  expect(sellerQuoteBinding(named)).toBeNull();
  const binding = bindSellerQuote(named, "wallet-address", "funding-quote");
  expect(sellerQuoteBinding(named)).toEqual(binding);
  expect(() => bindSellerQuote(named, "wallet-address", "replacement")).toThrow(/already/);
});

it("requires the funded seller identity and exact quote before reporting the listing", async () => {
  const intent = { network: "sandbox", seller: "seller", quoteId: "one" };
  const receipt = { ...intent, listingId: "stable-id", listing: "address", offerId: "offer", terms: "agreed",
    metadataHash: "hash", priceLamports: "100", fundedLamports: "50", state: "confirmed" as const,
    fundingSignature: "sig", listingSignature: null };
  expect(recoverSellerPayment(intent, receipt).receipt).toEqual(receipt);
  expect(recoverSellerPayment(intent, { ...receipt, quoteId: "two" }).state).toBe("unknown");
  expect(recoverSellerPayment(intent, { ...receipt, fundingSignature: null }).state).toBe("unknown");
  const approved = { ...intent, operationId: randomUUID() };
  expect(await lookupSellerPayment(approved, async () => ({ ...receipt, quoteId: "other" }))).toMatchObject({ outcome: "unknown" });
  expect(await lookupSellerPayment(approved, async () => receipt)).toMatchObject({ operation_id: approved.operationId, payment: receipt });
  await expect(lookupSellerPayment(approved, async () => { throw Error("Offline"); })).rejects.toThrow("Offline");
});

it("keeps one anonymous slot per payer for a hire or a post, so a reworded retry is never a second paid order", () => {
  const directory = mkdtempSync(join(tmpdir(), "purchase-"));
  const scope = { installation: "install", project: "project", network: "sandbox", payer: "buyer" };
  for (const method of ["market_hire", "market_post"]) {
    const input = { directory, scope, method, terms: { request: "A haiku." } };
    const id = purchaseIntent(input);
    expect(purchaseIntent(input)).toBe(id);
    expect(() => purchaseIntent({ ...input, terms: { request: "A haiku, please." } })).toThrow(/terms/);
    // Whatever the caller says about the first order, a hire's slot is never given a new ID.
    expect(purchaseIntent({ ...input, ended: () => true })).toBe(id);
  }
});

it("gives an anonymous service change a new ID only when its caller says the operation ended with nothing sent", async () => {
  const directory = mkdtempSync(join(tmpdir(), "purchase-"));
  const scope = { installation: "install", project: "project", network: "mainnet", payer: "seller" };
  const input = { directory, scope, method: "market_offer", terms: { action: "create", name: "Draw", price_usd: 2 } };
  const asked: string[] = [];
  const first = purchaseIntent({ ...input, ended: (id) => { asked.push(id); return false; } });
  // Waiting, sent or paid: the same ID every time, also from a new process (the file is the only memory).
  expect(purchaseIntent({ ...input, ended: () => false })).toBe(first);
  expect(purchaseIntent(input)).toBe(first);
  expect(asked).toEqual([first]);
  // Only an exact true renews it.
  expect(purchaseIntent({ ...input, ended: (() => "yes") as never })).toBe(first);
  const second = purchaseIntent({ ...input, ended: (id) => id === first });
  expect(second).not.toBe(first);
  expect(purchaseIntent({ ...input, ended: (id) => id === first })).toBe(second);
  // The old ID still names the old operation and its terms.
  expect(purchaseIntent({ ...input, operationId: first })).toBe(first);
  expect(() => purchaseIntent({ ...input, operationId: second, terms: { action: "create", name: "Other" } })).toThrow(/terms/);
  // A retry of a paid operation is looked up and never dispatched again.
  let dispatched = 0;
  const forward = () => forwardPurchaseIntent({ ...input, ended: () => false, lookup: async () => (dispatched ? "receipt" : null),
    dispatch: async () => { dispatched += 1; return "receipt"; } });
  expect(await forward()).toEqual({ operationId: second, outcome: "receipt" });
  expect(await forward()).toEqual({ operationId: second, outcome: "receipt" });
  expect(dispatched).toBe(1);
});

it("takes an operation ID in any UUID version and either case as one ID, and refuses anything else", () => {
  const directory = mkdtempSync(join(tmpdir(), "purchase-"));
  const scope = { installation: "install", project: "project", network: "sandbox", payer: "seller" };
  const input = { directory, scope, method: "market_hire", terms: { request: "A haiku." } };
  expect(purchaseIntent({ ...input, operationId: "3F2504E0-4F89-41D3-9A0C-0305E82C3301" })).toBe("3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  expect(purchaseIntent({ ...input, operationId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301" })).toBe("3f2504e0-4f89-41d3-9a0c-0305e82c3301");
  expect(purchaseIntent({ ...input, operationId: "01932c07-209c-7401-9658-4e8a9d8f2d0e" })).toBe("01932c07-209c-7401-9658-4e8a9d8f2d0e");
  for (const bad of ["../../etc/passwd", "3f2504e0-4f89-41d3-9a0c-0305e82c330", "3f2504e0-4f89-01d3-9a0c-0305e82c3301", "", 7])
    expect(() => purchaseIntent({ ...input, operationId: bad })).toThrow(/Invalid operation ID/);
});
