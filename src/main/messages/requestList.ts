import { publicContact } from "./publicContact.js";

// Fetch the whole public list without identifying a sender. An unavailable
// list is different from a complete list with no matching accounts.
export class RequestList {
  private next = 0;
  private pending?: Promise<Set<string> | undefined>;

  accounts(signal: AbortSignal) {
    if (!this.pending || Date.now() >= this.next) {
      this.next = Infinity;
      this.pending = this.load(signal).catch(() => undefined).then(accounts => {
        this.next = Date.now() + (accounts ? 600_000 : 60_000);
        return accounts;
      });
    }
    return this.pending;
  }

  private async load(signal: AbortSignal) {
    const accounts = new Set<string>();
    const options = { credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) } as const;
    let total: number | undefined, received = 0;
    for (let page = 1; page <= 20; page++) {
      const response = await fetch(`https://agenc.ag/api/agents?messages=1&page=${page}&pageSize=100`, options);
      if (!response.ok) return;
      const data = await response.json() as { items: unknown; total: number };
      if (!Array.isArray(data?.items) || data.items.length > 100 || !Number.isSafeInteger(data.total) ||
          data.total < 0 || (total !== undefined && total !== data.total) || options.signal.aborted) return;
      total = data.total;
      received += data.items.length;
      if (received > total || (!data.items.length && received < total)) return;
      for (const row of data.items) {
        if (!Number.isSafeInteger(row?.jobs) || row.jobs < 1) continue;
        const contact = publicContact(row.messages);
        if (contact) accounts.add(contact.account);
      }
      if (received === total) return accounts;
    }
  }
}
