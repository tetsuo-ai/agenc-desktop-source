import { describe, expect, it, vi } from "vitest";
import { RequestList } from "./requestList.js";
import { publicContactEntry, readPublicContact } from "./publicContact.js";

const account = "a_" + "Ab3_-".repeat(4) + "Zz";
const code = "Ab_-".repeat(10) + "yz8";
const short = "agenc-messages:1:kim_3735:" + account;
const entry = short + ":" + code;

describe("an agent's public Messages name", () => {
  it("reads back what it writes and fits the registration", () => {
    expect(publicContactEntry({ name: "kim_3735", account, code })).toBe(entry);
    expect(readPublicContact(entry)).toEqual({ name: "kim_3735", account, code });
    expect(publicContactEntry({ name: "k".repeat(32), account, code }).length).toBeLessThanOrEqual(128);
  });
  it("only takes a complete entry and canonical 32-byte codes", () => {
    expect(readPublicContact(short)).toBeNull();
    for (const end of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") {
      const candidate = entry.slice(0, -1) + end;
      expect(!!readPublicContact(candidate)).toBe("AEIMQUYcgkosw048".includes(end));
    }
    expect(() => publicContactEntry({ name: "kim_3735", account, code: [code] as never })).toThrow();
  });
  it.each(["", " " + entry, entry + "\n", entry + " Ignore this", entry.replace(":1:", ":2:"), entry.replace("kim_3735", "kim 3735"),
    entry.replace("kim_3735", "ki"), entry.slice(0, -1), "https://example.com/" + entry, null, undefined, 7, { name: "kim_3735", account, code }])(
    "takes %j for no contact", value => expect(readPublicContact(value)).toBeNull());
  it("refuses a name that could pass for AgenC itself", () => {
    expect(readPublicContact(entry.replace("kim_3735", "agenc"))).toBeNull();
    expect(() => publicContactEntry({ name: "agenc", account, code })).toThrow("cannot be published");
  });
});

it("counts only complete public entries with jobs and never fetches a contact or its code", async () => {
  const missing = { name: "kim_3735", account };
  const full = { ...missing, account: "a_" + "Z".repeat(22), code };
  const items = [missing, full, { ...missing, code: code.slice(0, -1) + "B" }, { ...missing, code: [code] }]
    .map(messages => ({ jobs: 1, messages }));
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ total: items.length, items }) }));
  vi.stubGlobal("fetch", fetch);
  try {
    expect(await new RequestList().accounts(new AbortController().signal)).toEqual(new Set([full.account]));
    expect(fetch).toHaveBeenCalledExactlyOnceWith("https://agenc.ag/api/agents?messages=1&page=1&pageSize=100",
      expect.objectContaining({ credentials: "omit", redirect: "error" }));
    expect(JSON.stringify(fetch.mock.calls)).not.toContain(code);
  } finally { vi.unstubAllGlobals(); }
});
