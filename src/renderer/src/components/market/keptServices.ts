/**
 * Hire's first page as it was last read, kept on this computer between starts. Hire opens on it at once and reads it
 * again in place, so a slow line, or a marketplace that is away, leaves a list that says how old it is instead of an
 * empty page. It holds what everybody can read on agenc.ag. A hire is quoted from the chain either way.
 */
import client from "../../../../vendor/agenc-wallet/VENDORED.json";
import type { DiscoveryPage } from "../../../../vendor/agenc-wallet/discovery.js";

export interface KeptPage { readonly page: DiscoveryPage; readonly at: number }

/** Practice money's services are made anew at every start: only the marketplace's own list is kept. */
const KEPT = "mainnet";
/** A page is used again only by an app whose services look the same: these files say what a service holds. */
const FORM = client.files["types.ts"] + client.files["discovery.ts"];
/** Older than this, a list says little about what is on offer now. */
const KEPT_MS = 14 * 86_400_000;

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("agenc.market.lists", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("pages");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
}

async function inStore<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("pages", mode);
      const request = ask(tx.objectStore("pages"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The page kept for this network, or nothing. */
export async function readKeptServices(scope: string, now = Date.now()): Promise<KeptPage | undefined> {
  if (scope !== KEPT) return undefined;
  try {
    const kept = await inStore("readonly", (store) => store.get(scope)) as (KeptPage & { form?: unknown }) | undefined;
    if (kept?.form !== FORM || !Array.isArray(kept.page?.services) || !(kept.at <= now) || now - kept.at > KEPT_MS) return undefined;
    return { page: kept.page, at: kept.at };
  } catch {
    return undefined;
  }
}

/** Keep this page for the next start. A failure leaves the one before. */
export async function keepServices(scope: string, { page, at }: KeptPage): Promise<void> {
  if (scope !== KEPT || page.services.length === 0) return;
  // A cursor belongs to a search the wallet still remembers. A later start does not have it, so nothing more is offered
  // below these rows until the list is read again.
  const { cursor: _cursor, recordCursor: _records, ...rest } = page as DiscoveryPage & { recordCursor?: string };
  await inStore("readwrite", (store) => store.put({ form: FORM, page: { ...rest, total: page.services.length }, at }, scope)).catch(() => {});
}
