import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ManagedInbox } from "../src/main/messages/managed.js";
import { walletRefusal } from "../src/main/market/marketHost.js";
import { WalletClientError } from "../src/vendor/agenc-wallet/socket-client.js";
import { Vault, type Identity } from "../src/main/messages/vault.js";
import type { PublicContact } from "../src/main/messages/publicContact.js";
import type { ListingView } from "../src/shared/messageListing.js";
import type { Session } from "../src/main/messages/process.js";

const native = vi.hoisted(() => ({ question: vi.fn(), focused: vi.fn(), copy: vi.fn() }));
vi.mock("electron", () => ({
  clipboard: { writeText: native.copy }, BrowserWindow: { getFocusedWindow: native.focused }, dialog: { showMessageBox: native.question },
  systemPreferences: { canPromptTouchID: () => false },
}));
vi.mock("../src/main/secureStorage.js", () => ({ secureStorage: {
  isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(value),
  decryptString: (bytes: Buffer) => bytes.toString(),
} }));
const clean: (() => void)[] = [];
afterEach(() => {
  for (const fn of clean.splice(0).reverse()) fn();
  vi.useRealTimers();
  vi.resetAllMocks();
});
const mine = { name: "rivers", account: "a_" + "Z".repeat(22), code: "A".repeat(43) };
const other = { ...mine, account: "a_" + "Y".repeat(22) };
const profile: Identity = { name: mine.name, owner: mine.account, pending: "ready", discoverable: true,
  local: "l".repeat(43), password: "p".repeat(43), peers: {}, locked: false };
const remove = { action: "delete", account: mine.account };
const ok = (result: unknown) => ({ ok: true, result });
// Include private data even on unrelated failures to check the projection.
const fail = (code: string, retryAt?: number) => walletRefusal({
  code, retryAt, message: "private diagnostics", signature: "private signature",
} as never);
function agent(id: string, contact: PublicContact | null = null) {
  return { id, name: id, contact, agent: `page${id}` as string | null, inUse: false, changeableAt: null as number | null };
}
function fixture(agents = [agent("Pine")], initial = profile) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "listing-")));
  clean.push(() => rmSync(home, { recursive: true, force: true }));
  const descriptor = createHash("sha256").update("fixture").digest("hex");
  const setup = { route: () => "direct" as const, home, path: "unused", pins: { arc: descriptor, descriptor } };
  const vault = new Vault(setup);
  vault.write(initial, true);
  vi.spyOn(vault, "profile").mockReturnValue(true);
  const parent = { isDestroyed: () => false, isFocused: () => true } as Electron.BrowserWindow;
  native.focused.mockReturnValue(parent);
  native.question.mockResolvedValue({ response: 1 });
  const calls: string[] = [];
  const values = { identity: { code: mine.code }, settings: { route: "direct", relay: "fixture" }, chats: [], retention: { retention: "forever" },
    account: { id: initial.owner, is_removed: false, login_name: initial.name }, account_settings: { nicknames: [initial.name] },
    status: { status: "online", nickname: "alias", has_chats: true } };
  const session: Session = { stop() {}, async call(method) {
    calls.push(method);
    return values[method as keyof typeof values] ?? null;
  } };
  const write = vi.fn(async (a: ReturnType<typeof agent>, params: { contact: PublicContact | null; expected: PublicContact | null }) => {
    if (JSON.stringify(params.expected) !== JSON.stringify(a.contact)) return fail("CONTACT_CHANGED");
    a.contact = params.contact;
    return ok({ contact: params.contact, signature: "private signature" });
  });
  const instance = { id: "local", gone: new Promise<void>(() => {}) };
  const market = { state: { status: "ready", network: "mainnet" }, offline: false, hasMainnetWallet: true, walletInstance: () => instance,
    call: vi.fn(async (method: string, params: { agentId: string }, allowed?: () => boolean) => {
      calls.push(method);
      if (market.offline) return fail("NETWORK");
      if (method === "overview") return ok({ network: "mainnet", agents: agents.map(({ id, name }) => ({ id, name })) });
      const a = agents.find(a => a.id === params.agentId)!;
      if (method === "agents.contact") return ok({ ...a });
      if (method !== "agents.setContact" || !allowed?.()) return fail("NOT_AVAILABLE");
      return write(a, params as never);
    }),
  };
  const changes: ListingView[] = [];
  const start = () => {
    const host = new ManagedInbox(setup, vi.fn(), () => true, async () => session, vault, async () => {});
    clean.push(() => host.dispose());
    const listing = host.bindListing(market as never, view => changes.push(view));
    const press = (key?: string, focused = () => true) => listing.press(key, parent, focused);
    const page = async () => (await listing.read()).pages[0]!;
    return { host, listing, press, page };
  };
  return { ...start(), start, market, agents, values, session, vault, write, calls, changes };
}

it("offers only registered local agents, and no switch before login, after lock or on a practice network", async () => {
  const f = fixture([agent("Pine"), agent("Ash"), { ...agent("Fir"), agent: null }]);
  expect((await f.listing.read()).pages).toEqual([]);
  expect(f.market.call).not.toHaveBeenCalled();
  await f.host.resume();
  const { pages } = await f.listing.read();
  expect(pages.map(p => p.label)).toEqual(["Pine", "Ash"]);
  expect(pages.every(p => p.state === "off")).toBe(true);
  f.market.state.network = "sandbox";
  expect((await f.listing.read()).pages).toEqual([]);
  f.market.state.network = "mainnet";
  f.agents.splice(0, 2);
  expect((await f.listing.read()).pages).toEqual([]);
  await f.host.handle({ action: "lock" });
  const next = f.start();
  await next.host.resume();
  expect((await next.listing.read()).pages).toEqual([]);
  await f.press(pages[1].publish);
  expect(native.question).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});

it("asks once for each change on the chosen page, including switching off", async () => {
  const f = fixture([agent("Pine"), agent("Ash")]);
  await f.host.resume();
  const key = (await f.listing.read()).pages[1].publish;
  const saved = await f.press(key);
  expect(native.question).toHaveBeenCalledTimes(1);
  const question = native.question.mock.calls[0][1];
  expect(question).toMatchObject({ buttons: ["Cancel", "Let others find me"], defaultId: 0, cancelId: 0 });
  for (const part of ["@rivers", "Ash", "account", "contact code", "anyone", "wallet", "what it holds", "services", "finished jobs", "remove", "public history", "network fee", "usually 0.000005 SOL"])
    expect(`${question.message} ${question.detail}`.toLowerCase()).toContain(part.toLowerCase());
  expect(f.write.mock.calls[0][1]).toEqual({ agentId: "Ash", contact: mine, expected: null });
  expect(saved.pages[1]).toMatchObject({ state: "public", name: mine.name });
  expect(f.vault.read()?.listed).toBe(true);
  await f.press(saved.pages[1].remove);
  expect(f.write.mock.calls[1][1]).toEqual({ agentId: "Ash", contact: null, expected: mine });
  expect(native.question).toHaveBeenCalledTimes(2);
  expect(native.question.mock.calls[1][1]).toMatchObject({ buttons: ["Cancel", "Remove"], defaultId: 0, cancelId: 0 });
  expect(f.vault.read()?.listed).toBe(false);
});

it.each(["publish", "replace", "remove", "remove old"])("can cancel %s without a write or a reusable button", async action => {
  const previous = action === "publish" ? null : action === "remove" ? mine : { ...other, name: "former" };
  const f = fixture([agent("Pine", previous)]);
  await f.host.resume();
  const page = await f.page();
  const removing = action.startsWith("remove");
  const key = removing ? page.remove : page.publish;
  native.question.mockResolvedValueOnce({ response: 0 });
  await f.press(key);
  await f.press(key);
  expect(f.calls).not.toContain("agents.setContact");
  expect(f.vault.read()?.listingCheck).toBeUndefined();
  expect(native.question).toHaveBeenCalledOnce();
  const question = native.question.mock.calls[0][1];
  expect(question).toMatchObject({ defaultId: 0, cancelId: 0, buttons: ["Cancel", expect.any(String)] });
  const words = `${question.message} ${question.detail}`;
  for (const part of ["Pine", "account", "public history", "usually 0.000005 SOL"]) expect(words).toContain(part);
  if (previous) expect(words).toContain(`@${previous.name}`);
  if (!removing) expect(words).toContain("@rivers");
});

it.each([other, { ...mine, name: "former" }, { ...mine, code: "c".repeat(43) }])("does not inherit a restored or replaced contact %j", async previous => {
  const f = fixture([agent("Pine", previous)], { ...profile, listed: true });
  await f.host.resume();
  const page = await f.page();
  expect(page.state).toBe("other");
  expect(page.remove).toBeTruthy();
  expect(f.vault.read()?.listed).toBe(false);
  expect(JSON.stringify(page)).not.toContain(previous.account);
  native.question.mockResolvedValueOnce({ response: 0 });
  await f.press(page.publish);
  expect(f.write).not.toHaveBeenCalled();
  await f.press((await f.page()).publish);
  expect(f.write.mock.calls[0][1]).toEqual({ agentId: "Pine", contact: mine, expected: previous });
});

it("does not touch other text or pass malformed or extra fields into the shell or the next write", async () => {
  const f = fixture([{ ...agent("Pine"), inUse: true }, agent("Ash", { ...mine, name: "hidden\nturn on" })]);
  await f.host.resume();
  const view = await f.listing.read();
  expect(view.pages.map(p => p.state)).toEqual(["inUse", "inUse"]);
  expect(JSON.stringify(view)).not.toMatch(/hidden|turn on|private|a_ZZZ/);
  await f.press("Pine");
  await f.press({ action: "publish", agentId: "Ash", contact: mine } as never);
  expect(f.write).not.toHaveBeenCalled();
  expect(native.question).not.toHaveBeenCalled();
});

it("checks the signed-in name again after consent and refuses a removed account", async () => {
  const f = fixture();
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    f.values.account.is_removed = true;
    return { response: 1 };
  });
  await f.press((await f.page()).publish);
  expect(f.write).not.toHaveBeenCalled();
  f.values.account.is_removed = false;
  f.values.account_settings.nicknames = ["alias"];
  expect((await f.page()).publish).toBeUndefined();
  f.values.status.status = "off";
  expect((await f.listing.read()).pages.some(p => p.publish)).toBe(false);
});

it("leaves the last confirmed flag alone when the connection fails", async () => {
  const f = fixture([agent("Pine", mine)]);
  await f.host.resume();
  const page = await f.page();
  f.market.offline = true;
  const failed = await f.press(page.remove);
  expect(failed.notice).toMatch(/connection/i);
  expect(JSON.stringify(failed)).not.toContain("private");
  expect(f.vault.read()?.listed).toBe(true);
  expect(f.write).not.toHaveBeenCalled();
});

it("serializes two windows, drops a stale press and never approves from a replaced window", async () => {
  const f = fixture();
  await f.host.resume();
  const key = (await f.page()).publish;
  let focused = true;
  const answer = Promise.withResolvers<{ response: number }>();
  native.question.mockReturnValueOnce(answer.promise);
  const first = f.press(key, () => focused);
  await vi.waitFor(() => expect(native.question).toHaveBeenCalledOnce());
  await f.press(key);
  focused = false;
  answer.resolve({ response: 1 });
  await first;
  expect(f.write).not.toHaveBeenCalled();
  await f.press(key);
  expect(native.question).toHaveBeenCalledTimes(1);
});

it("shows the wait, retries TOO_SOON only once and keeps the original approval", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  const due = Date.now() + 3000;
  f.write.mockImplementationOnce(async () => fail("CONTACT_TOO_SOON", due));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(2999);
  expect(f.changes.some(v => v.retryAt === due)).toBe(true);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.vault.read()?.listed).toBeFalsy();
  await vi.advanceTimersByTimeAsync(1);
  expect((await task).pages[0].state).toBe("public");
  expect(native.question).toHaveBeenCalledTimes(1);
  expect(f.write).toHaveBeenCalledTimes(2);
});

it("explains loss of focus during the minute without claiming that the page changed", async () => {
  vi.useFakeTimers();
  const f = fixture([{ ...agent("Pine", mine), changeableAt: Date.now() + 60_000 }]);
  await f.host.resume();
  let front = true;
  const task = f.press((await f.page()).remove, () => front);
  await vi.advanceTimersByTimeAsync(59_999);
  expect(f.changes.at(-1)?.retryAt).toBe(Date.now() + 1);
  front = false;
  await vi.advanceTimersByTimeAsync(1);
  const result = await task;
  expect(result.notice).toMatch(/nothing (was )?changed.*AgenC.*not in front/i);
  expect(result.notice).not.toMatch(/page changed/i);
  expect(f.write).not.toHaveBeenCalled();
});

it.each(["lock", "replace", "disconnect"])('cancels a queued change on %s', async why => {
  vi.useFakeTimers();
  const f = fixture([{ ...agent("Pine"), changeableAt: Date.now() + 4000 }]);
  await f.host.resume();
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(10);
  expect(f.write).not.toHaveBeenCalled();
  if (why === "lock") await f.host.handle({ action: "lock" });
  if (why === "replace") f.agents[0].contact = other;
  if (why === "disconnect") f.values.status.status = "off";
  await vi.advanceTimersByTimeAsync(5000);
  await task;
  expect(f.write).not.toHaveBeenCalled();
});

it.each(["CONTACT_UNCONFIRMED", "NETWORK", "success"])('reads again without resending after %s, even when the answer claims success', async code => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  f.write.mockImplementationOnce(async () => code === "success" ? ok({ contact: mine }) : fail(code));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(10000);
  const view = await task;
  expect(view.notice).toMatch(/not confirmed/i);
  expect(JSON.stringify(view)).not.toContain("private");
  expect(view.pages[0].state).toBe("off");
  expect(f.vault.read()?.listed).toBeFalsy();
  expect(f.calls.slice(f.calls.indexOf("agents.setContact")).filter(c => c === "agents.contact").length).toBeGreaterThanOrEqual(2);
  f.agents[0].contact = mine;
  expect((await f.page()).state).toBe("public");
  expect(f.vault.read()?.listed).toBe(true);
  expect(f.write).toHaveBeenCalledOnce();
});

it("reconciles a restart during saving without replaying the write or trusting its reply", async () => {
  const f = fixture();
  await f.host.resume();
  const answer = Promise.withResolvers<ReturnType<typeof ok>>();
  f.write.mockReturnValueOnce(answer.promise);
  const task = f.press((await f.page()).publish);
  await vi.waitFor(() => expect(f.write).toHaveBeenCalledOnce());
  expect(f.changes.at(-1)?.busy).toBe(true);
  expect(f.vault.read()?.listed).toBeFalsy();
  f.host.dispose();
  f.agents[0].contact = mine;
  const next = f.start();
  await next.host.resume();
  await vi.waitFor(() => expect(f.vault.read()?.listed).toBe(true));
  answer.resolve(ok({ contact: null }));
  await task;
  expect((await next.page()).state).toBe("public");
  expect(f.write).toHaveBeenCalledOnce();
});

it("keeps a signature only for an unconfirmed contact change", () => {
  for (const code of ["NETWORK", "CONTACT_CHANGED", "CONTACT_TOO_SOON", "INTERNAL"])
    expect(fail(code).error).not.toHaveProperty("signature");
  const error = new WalletClientError("CONTACT_UNCONFIRMED", "Check again.", undefined, undefined, "private signature");
  expect(walletRefusal(error, "overview").error).not.toHaveProperty("signature");
  expect(walletRefusal(error, "agents.setContact").error).toHaveProperty("signature", "private signature");
  expect(fail("CONTACT_UNCONFIRMED").error).toHaveProperty("signature", "private signature");
});

it("keeps a late signature only with the same owner's open check, without unlocking the profile", async () => {
  for (const owner of [other.account, mine.account]) {
    const f = fixture([agent("Pine", mine)]);
    await f.host.resume();
    const answer = Promise.withResolvers<ReturnType<typeof fail>>();
    f.write.mockReturnValueOnce(answer.promise);
    const saving = f.press((await f.page()).remove);
    await vi.waitFor(() => expect(f.write).toHaveBeenCalledOnce());
    await f.host.handle({ action: "lock" });
    if (owner !== mine.account) f.vault.write({ ...f.vault.read()!, owner });
    answer.resolve(fail("CONTACT_UNCONFIRMED"));
    await saving;
    const saved = f.vault.read()!;
    expect(saved.locked).toBe(true);
    expect(saved.listingCheck?.signature).toBe(owner === mine.account ? "private signature" : undefined);
    expect((await f.listing.read()).pages).toEqual([]);
    expect(f.write).toHaveBeenCalledOnce();
  }
});

it("seals an unconfirmed signature across restarts and drops it on readback without displaying or replaying it", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  f.write.mockImplementationOnce(async () => fail("CONTACT_UNCONFIRMED"));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(2000);
  const first = await task;
  f.host.dispose();
  const next = f.start();
  await next.host.resume();
  const pending = await next.listing.read();
  expect(f.vault.read()?.listingCheck).toMatchObject({ agent: "pagePine", publishing: true, signature: "private signature" });
  f.agents[0].contact = mine;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.vault.read()?.listingCheck).toBeUndefined();
  expect(f.vault.read()?.listed).toBe(true);
  expect(f.write).toHaveBeenCalledOnce();
  expect(JSON.stringify([first, pending, f.changes, native.question.mock.calls, await next.host.handle({ action: "start" })])).not.toContain("private");
});

it("rejects malformed signatures in the sealed check", () => {
  const f = fixture();
  for (const signature of [true, "", "s".repeat(1024)]) {
    const listingCheck = { agent: "pagePine", publishing: false, until: Date.now(), signature };
    expect(() => f.vault.write({ ...profile, listingCheck: listingCheck as never })).toThrow();
  }
});

it("deletes only after every entry pinned to this account is gone, even with no saved flag", async () => {
  const f = fixture([agent("Ash", other), agent("Pine", mine), agent("Elm", { ...mine, name: "former" })]);
  await f.host.resume();
  await f.listing.read();
  expect(await f.host.handle(remove)).toMatchObject({ ok: true, inbox: { mode: "new" } });
  expect(native.question.mock.calls[0][1].detail).toMatch(/public.*name/i);
  expect(native.question).toHaveBeenCalledOnce();
  expect(f.write.mock.calls.map(([, p]) => p.contact)).toEqual([null, null]);
  expect(f.calls.lastIndexOf("agents.contact")).toBeLessThan(f.calls.indexOf("delete_account"));
  expect(f.agents.map(a => a.contact)).toEqual([other, null, null]);
  expect(f.vault.exists()).toBe(false);
});

const ordinaryDeletion = {
  type: "warning", buttons: ["Cancel", "Delete account"], defaultId: 0, cancelId: 0,
  message: "Delete your Messages account permanently?",
  detail: "This removes your account and its local profile. Other people may still have copies of messages.",
};

it("reads before asking once about every removal and its fee, even after an empty scan", async () => {
  const f = fixture([agent("Pine"), agent("Elm"), agent("Ash", other)]);
  await f.host.resume();
  await f.listing.read();
  f.calls.length = 0;
  f.agents[0].contact = mine;
  f.agents[1].contact = { ...mine, name: "former" };
  const save = vi.spyOn(f.vault, "write");
  native.question.mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(f.calls.filter(c => c === "agents.contact")).toHaveLength(3);
  expect(native.question).toHaveBeenCalledOnce();
  const question = native.question.mock.calls[0][1];
  expect(question).toMatchObject({ defaultId: 0, cancelId: 0, buttons: ["Cancel", "Delete account"] });
  for (const [label, name] of [["Pine", "@rivers"], ["Elm", "@former"]]) {
    const line = question.detail.split("\n").find((s: string) => s.includes(label));
    expect(line).toContain(name);
    expect(line).toContain("usually 0.000005 SOL");
  }
  expect(question.detail).not.toContain("Ash");
  expect(save).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
  expect(f.calls).not.toContain("delete_account");
});

it("asks about the new name if an entry changes during the deletion wait", async () => {
  vi.useFakeTimers();
  const f = fixture([{ ...agent("Pine", mine), changeableAt: Date.now() + 60_000 }]);
  await f.host.resume();
  native.question.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  const deletion = f.host.handle(remove);
  await vi.advanceTimersByTimeAsync(59_999);
  f.agents[0].contact = { ...mine, name: "newname" };
  await vi.advanceTimersByTimeAsync(1);
  await deletion;
  expect(native.question.mock.calls[1][1].detail).toContain("@newname");
  expect(f.write).not.toHaveBeenCalled();
  expect(f.calls).not.toContain("delete_account");
});

it.each(["empty", "another account", "unavailable", "expired check"])("keeps the original deletion question for %s", async why => {
  const listingCheck = why === "expired check" ? { agent: "pagePine", publishing: true, until: Date.now() - 1 } : undefined;
  const f = fixture([agent("Pine", why === "another account" ? other : null)], { ...profile, listingCheck });
  f.market.offline = why === "unavailable" || why === "expired check";
  await f.host.resume();
  await f.host.handle(remove);
  expect(native.question).toHaveBeenCalledOnce();
  expect(native.question.mock.calls[0][1]).toEqual(ordinaryDeletion);
  expect(f.write).not.toHaveBeenCalled();
  expect(f.calls).toContain("delete_account");
});

it.each(["new page", "new name", "new registration", "new label"])("requires fresh consent for a %s found after the deletion question", async why => {
  const f = fixture([agent("Pine", why === "new page" ? null : mine)]);
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    if (why === "new page") f.agents.push(agent("Elm", mine));
    if (why === "new name") f.agents[0].contact = { ...mine, name: "newname" };
    if (why === "new registration") f.agents[0].agent = "different";
    if (why === "new label") f.agents[0].name = "New label";
    return { response: 1 };
  }).mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(f.write).not.toHaveBeenCalled();
  expect(f.calls).not.toContain("delete_account");
  expect(native.question).toHaveBeenCalledTimes(2);
  const second = native.question.mock.calls[1][1];
  expect(second.detail).toContain(why === "new name" ? "@newname" : "@rivers");
  expect(second.detail).toContain(why === "new page" ? "Elm" : f.agents[0].name);
  expect(second.detail).toContain("usually 0.000005 SOL");
});

it("asks again for an entry discovered on the final read after a removal", async () => {
  const f = fixture([agent("Pine", mine), agent("Elm")]);
  await f.host.resume();
  f.write.mockImplementationOnce(async a => {
    a.contact = null;
    f.agents[1].contact = mine;
    return ok({ contact: null });
  });
  native.question.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(native.question.mock.calls[1][1].detail).toContain("Elm");
  expect(f.agents[1].contact).toEqual(mine);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.calls).not.toContain("delete_account");
});

it("removes a newly discovered entry only after a second yes that names it", async () => {
  const f = fixture([agent("Pine", mine), agent("Elm")]);
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    f.agents[1].contact = { ...mine, name: "former" };
    return { response: 1 };
  });
  const result = await f.host.handle(remove);
  expect(native.question).toHaveBeenCalledTimes(2);
  expect(native.question.mock.calls[0][1].detail).not.toContain("Elm");
  expect(native.question.mock.calls[1][1].detail).toContain("@former");
  expect(native.question.mock.invocationCallOrder[1]).toBeLessThan(f.write.mock.invocationCallOrder[1]);
  expect(f.write.mock.calls[1][1]).toEqual({ agentId: "Elm", expected: { ...mine, name: "former" }, contact: null });
  expect(result).toMatchObject({ ok: true, inbox: { mode: "new" } });
});

it.each([0, 1])("warns before deleting offline and honors the separate decision %i", async response => {
  const f = fixture([agent("Pine", mine)]);
  await f.host.resume();
  await f.listing.read();
  f.market.offline = true;
  native.question.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response });
  await f.host.handle(remove);
  expect(native.question).toHaveBeenCalledTimes(2);
  expect(native.question.mock.calls[0][1].detail).toMatch(/could not check the marketplace/i);
  expect(native.question.mock.calls[1][1]).toMatchObject({ defaultId: 0, cancelId: 0, buttons: ["Cancel", "Delete anyway"] });
  expect(f.calls.includes("delete_account")).toBe(!!response);
  if (!response) expect(f.vault.read()?.listed).toBe(true);
  else {
    expect(f.vault.exists()).toBe(false);
    f.market.offline = false;
    f.vault.write({ ...profile, owner: other.account }, true);
    f.values.account.id = other.account;
    const next = f.start();
    await next.host.resume();
    const old = await next.page();
    expect(old.state).toBe("other");
    await next.press(old.remove);
    expect(f.agents[0].contact).toBeNull();
    expect(f.write).toHaveBeenCalledOnce();
  }
});

it("mentions an unavailable marketplace with an open check and never treats the warning as consent to remove", async () => {
  const listingCheck = { agent: "pagePine", publishing: true, until: Date.now() + 120_000 };
  const f = fixture([agent("Pine", mine)], { ...profile, listingCheck });
  f.market.offline = true;
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    f.market.offline = false;
    return { response: 1 };
  }).mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(native.question.mock.calls[0][1].detail).toMatch(/could not check the marketplace/i);
  expect(f.write).not.toHaveBeenCalled();
  expect(f.calls).not.toContain("delete_account");
});

it("after an uncertain publish, only reads across restarts and warns before deleting the account", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  f.write.mockImplementationOnce(async () => fail("CONTACT_UNCONFIRMED"));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(2000);
  expect((await task).notice).toMatch(/not confirmed/i);
  f.host.dispose();
  const next = f.start();
  await next.host.resume();
  const view = await next.listing.read();
  expect(view.notice).toMatch(/not confirmed/i);
  expect(view.pages[0].publish).toBeUndefined();
  native.question.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await next.host.handle(remove);
  expect(f.calls).not.toContain("delete_account");
  f.agents[0].contact = mine;
  await vi.advanceTimersByTimeAsync(15000);
  expect(f.vault.read()?.listed).toBe(true);
  expect(f.write).toHaveBeenCalledOnce();
});

it("does not resend an unconfirmed removal on deletion, or clear listed until readback", async () => {
  vi.useFakeTimers();
  const f = fixture([agent("Pine", mine)]);
  await f.host.resume();
  f.write.mockImplementationOnce(async () => fail("CONTACT_UNCONFIRMED"));
  const task = f.press((await f.page()).remove);
  await vi.advanceTimersByTimeAsync(2000);
  expect((await task).notice).toMatch(/not confirmed/i);
  expect(f.vault.read()?.listed).toBe(true);
  native.question.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.calls).not.toContain("delete_account");
  f.agents[0].contact = null;
  expect((await f.page()).state).toBe("off");
  expect(f.vault.read()?.listed).toBe(false);
});

it("stops at a second cooldown and never retries a different field or registration", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  f.write.mockImplementation(async () => fail("CONTACT_TOO_SOON", Date.now() + 200));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await task).pages[0].state).toBe("off");
  expect(f.write).toHaveBeenCalledTimes(2);
  f.write.mockImplementationOnce(async a => { a.inUse = true; return fail("CONTACT_FIELD_IN_USE"); });
  expect((await f.press((await f.page()).publish)).pages[0].state).toBe("inUse");
  f.agents[0].inUse = false;
  f.write.mockImplementationOnce(async a => { a.contact = other; return fail("CONTACT_CHANGED"); });
  const result = await f.press((await f.page()).publish);
  expect(result.pages[0].state).toBe("other");
  f.agents[0].agent = "newPage";
  await f.press(result.pages[0].remove);
  expect(f.write).toHaveBeenCalledTimes(4);
});

it("keeps listed true while a second page still shows this account", async () => {
  const f = fixture([agent("Pine", mine), agent("Ash", mine)]);
  await f.host.resume();
  await f.press((await f.page()).remove);
  expect(f.vault.read()?.listed).toBe(true);
  expect(f.agents[1].contact).toEqual(mine);
  expect(() => f.vault.write({ ...profile, listed: "yes" as never })).toThrow();
});

it("rejects a disconnected login, a lost nickname, and every request from the private pane", async () => {
  const f = fixture();
  await f.host.resume();
  const key = (await f.page()).publish;
  expect(await f.host.handle({ action: "agents.setContact", key, contact: mine })).toMatchObject({ ok: false });
  f.values.status.status = "off";
  await f.press(key);
  f.values.status.status = "online";
  const again = (await f.page()).publish;
  f.values.account_settings.nicknames = [];
  await f.press(again);
  expect(native.question).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});

it("keeps a confirmed removal through an offline account deletion and recovery", async () => {
  const f = fixture([agent("Pine", mine)]);
  await f.host.resume();
  const call = f.session.call;
  f.session.call = async method => {
    if (method === "delete_account") {
      f.values.status.status = "off";
      throw Error("offline");
    }
    return call(method);
  };
  expect(await f.host.handle(remove)).toMatchObject({ ok: false });
  expect(f.vault.deletion()).toBe("pending");
  expect(f.vault.read()?.listed).toBe(false);
  expect(f.vault.read()?.listingCheck).toBeUndefined();
  expect(f.agents[0].contact).toBeNull();
  expect((await f.listing.read()).pages).toEqual([]);
  f.host.dispose();
  f.values.account.is_removed = true;
  const next = f.start();
  await next.host.resume();
  expect(f.vault.exists()).toBe(false);
  expect(f.write).toHaveBeenCalledOnce();
});

it("never dispatches after a profile lock during a question or a failed save to secure storage", async () => {
  const f = fixture();
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    await f.host.handle({ action: "lock" });
    return { response: 1 };
  });
  await f.press((await f.page()).publish);
  expect(f.write).not.toHaveBeenCalled();
  await f.host.handle({ action: "resume" });
  const key = (await f.page()).publish;
  expect(key).toBeTruthy();
  vi.spyOn(f.vault, "write").mockImplementationOnce(() => { throw Error("private diagnostic"); });
  const result = await f.press(key);
  expect(JSON.stringify(result)).not.toContain("private diagnostic");
  expect(f.write).not.toHaveBeenCalled();
});

it("says nothing about sharing for an unused profile with Market off, with or without a saved setup", async () => {
  const f = fixture();
  f.market.state.status = "off";
  await f.host.resume();
  native.question.mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(f.calls).not.toContain("delete_account");
  expect(native.question.mock.calls[0][1]).toEqual(ordinaryDeletion);
  f.market.hasMainnetWallet = false;
  expect((await f.listing.read()).pages).toEqual([]);
  await f.host.handle(remove);
  expect(native.question).toHaveBeenCalledTimes(2);
  expect(native.question.mock.calls[1][1]).toEqual(ordinaryDeletion);
  expect(f.calls).toContain("delete_account");
  expect(f.market.call).not.toHaveBeenCalled();
});

it.each([false, true])("limits background checks while Market stays off, pending %s", async pending => {
  vi.useFakeTimers();
  const listingCheck = pending ? { agent: "pagePine", publishing: true, until: Date.now() + 120_000 } : undefined;
  const f = fixture(undefined, { ...profile, listingCheck });
  f.market.state.status = "off";
  await f.host.resume();
  await f.listing.read();
  f.calls.length = 0;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.calls.includes("account")).toBe(pending);
  await vi.advanceTimersByTimeAsync(60_000);
  f.calls.length = 0;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.calls).toEqual([]);
  expect(f.write).not.toHaveBeenCalled();
});

it("cannot publish without a valid local identity", async () => {
  const f = fixture();
  f.values.identity = null as never;
  await f.host.resume();
  const view = await f.listing.read();
  expect(view.notice).toMatch(/cannot check contacts/i);
  await f.press(view.pages[0]?.publish);
  expect(f.write).not.toHaveBeenCalled();
  expect(native.question).not.toHaveBeenCalled();
});

it.each(["own", "public"])("requires a fresh decision if only the %s code changes during the question", async which => {
  const f = fixture([agent("Pine", other)]);
  await f.host.resume();
  const key = (await f.page()).publish;
  native.question.mockImplementationOnce(async () => {
    if (which === "own") f.values.identity.code = "s".repeat(43);
    else f.agents[0].contact = { ...other, code: "s".repeat(43) };
    return { response: 1 };
  });
  await f.press(key);
  expect(native.question).toHaveBeenCalledOnce();
  expect(f.write).not.toHaveBeenCalled();
  const next = await f.page();
  expect(JSON.stringify(next)).not.toContain(mine.code);
  await f.press(next.publish);
  expect(native.question).toHaveBeenCalledTimes(2);
  expect(f.write.mock.calls[0][1].contact?.code).toBe(f.values.identity.code);
});

it("copies only the confirmed public name and current contact code in main", async () => {
  const f = fixture();
  await f.host.resume();
  const result = await f.host.copyContact(() => true);
  expect(native.copy).toHaveBeenCalledExactlyOnceWith("https://agenc.ag/chat#rivers:" + mine.code);
  expect(result).toBe("Contact copied.");
  expect(f.calls).toContain("identity");
  expect(f.calls).not.toContain("send");
  expect(f.market.call.mock.calls.some(([m]) => m === "agents.setContact")).toBe(false);
});

it("copies the same complete contact from chat without returning the code to the page", async () => {
  const f = fixture();
  await f.host.resume();
  const answer = await f.host.handle({ action: "copy" }, () => true);
  expect(native.copy).toHaveBeenCalledExactlyOnceWith("https://agenc.ag/chat#rivers:" + mine.code);
  expect(answer).toMatchObject({ ok: true, inbox: { state: "open", notice: "Contact copied." } });
  expect(JSON.stringify(answer)).not.toContain(mine.code);
});

it.each(["code", "nickname", "owner", "document"])("refuses a chat copy after losing the %s", async why => {
  const f = fixture();
  await f.host.resume();
  if (why === "code") f.values.identity = null as never;
  if (why === "nickname") f.values.account_settings.nicknames = [];
  if (why === "owner") f.values.account.id = other.account;
  const original = f.session.call;
  let live = true;
  f.session.call = async method => {
    if (method === "identity" && why === "document") live = false;
    return original(method);
  };
  const answer = await f.host.handle({ action: "copy" }, () => live);
  expect(answer).toEqual({ ok: false, error: await f.host.copyContact(() => live) });
  expect(native.copy).not.toHaveBeenCalled();
});

it.each(["identity", "account_settings"])("says that it is still connecting while %s has no answer", async method => {
  const f = fixture();
  await f.host.resume();
  const original = f.session.call;
  f.session.call = async m => {
    if (m === method) throw Error("private diagnostic");
    return original(m);
  };
  expect(await f.host.copyContact(() => true)).toBe("Messages is still connecting. Try again in a moment.");
  expect(native.copy).not.toHaveBeenCalled();
  f.session.call = original;
  expect(await f.host.copyContact(() => true)).toBe("Contact copied.");
});

it.each(["missing", "invalid", "focus", "lock", "account"])("keeps the clipboard untouched on %s", async why => {
  const f = fixture();
  await f.host.resume();
  if (why === "missing") f.values.identity = null as never;
  if (why === "invalid") f.values.identity.code = mine.code.slice(0, -1) + "B";
  if (why === "lock") await f.host.handle({ action: "lock" });
  if (why === "account") f.values.account.id = other.account;
  const notice = await f.host.copyContact(() => why !== "focus");
  expect(notice).not.toBe("Contact copied.");
  if (why === "missing" || why === "invalid") expect(notice).toMatch(/cannot check contacts/i);
  expect(native.copy).not.toHaveBeenCalled();
});

it.each(["renamed", "removed", "lost nickname"])("never copies a stale public contact when %s during the identity read", async why => {
  const f = fixture();
  await f.host.resume();
  await f.listing.read();
  const original = f.session.call;
  f.session.call = async m => {
    if (m === "identity") {
      if (why === "renamed") f.values.account.login_name = "another";
      if (why === "removed") f.values.account.is_removed = true;
      if (why === "lost nickname") f.values.account_settings.nicknames = [];
    }
    return original(m);
  };
  expect(await f.host.copyContact(() => true)).not.toBe("Contact copied.");
  expect(native.copy).not.toHaveBeenCalled();
});

it.each(["publish", "remove", "read"])("ends a stalled Market %s without repeating a write or losing its readback", async action => {
  vi.useFakeTimers();
  const f = fixture([agent("Pine", action === "remove" ? mine : null)]);
  await f.host.resume();
  const page = await f.page();
  const deferred = Promise.withResolvers<ReturnType<typeof ok>>();
  if (action === "read") f.market.call.mockReturnValueOnce(deferred.promise);
  else f.write.mockReturnValueOnce(deferred.promise);
  const completed = vi.fn();
  const task = (action === "read" ? f.listing.read() : f.press(action === "remove" ? page.remove : page.publish)).then(completed);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(completed).toHaveBeenCalledOnce();
  const view = completed.mock.calls[0][0];
  expect(view.notice).toMatch(action === "read" ? /could not check/i : /not confirmed/i);
  expect(f.listing.busy).toBe(false);
  if (action !== "read") {
    expect(f.vault.read()?.listingCheck?.publishing).toBe(action === "publish");
    expect(native.question.mock.calls[0][1].detail).toContain("0.000005 SOL");
    expect(native.question.mock.invocationCallOrder[0]).toBeLessThan(f.write.mock.invocationCallOrder[0]);
  }
  deferred.resolve(ok({ contact: mine }));
  await task;
  expect(f.write).toHaveBeenCalledTimes(action === "read" ? 0 : 1);
});

it("keeps a pending publish tied to the exact code approved even if another code is public on restart", async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.host.resume();
  f.write.mockResolvedValueOnce(fail("CONTACT_UNCONFIRMED"));
  const task = f.press((await f.page()).publish);
  await vi.advanceTimersByTimeAsync(2000);
  expect((await task).notice).toMatch(/not confirmed/i);
  f.host.dispose();
  f.values.identity.code = "s".repeat(43);
  f.agents[0].contact = { ...mine, code: f.values.identity.code };
  const next = f.start();
  await next.host.resume();
  const result = await next.listing.read();
  expect(result.notice).toMatch(/not confirmed/i);
  expect(result.pages[0].remove).toBeUndefined();
  expect(f.write).toHaveBeenCalledOnce();
});

it("requires a separate decision if the second deletion scan fails after a clear first one", async () => {
  const f = fixture();
  await f.host.resume();
  await f.listing.read();
  native.question.mockImplementationOnce(async () => {
    f.market.offline = true;
    return { response: 1 };
  }).mockResolvedValueOnce({ response: 0 });
  await f.host.handle(remove);
  expect(native.question.mock.calls.at(-1)?.[1].buttons).toEqual(["Cancel", "Delete anyway"]);
  expect(f.calls).not.toContain("delete_account");
  expect(f.write).not.toHaveBeenCalled();
});

it.each([true, false])("stops a deletion if the device is removed during consent, listed %s", async listed => {
  const f = fixture([agent("Pine", listed ? mine : null)]);
  await f.host.resume();
  native.question.mockImplementationOnce(async () => {
    f.values.account.is_removed = true;
    return { response: 1 };
  });
  expect((await f.host.handle(remove)).ok).toBe(false);
  expect(f.calls).not.toContain("delete_account");
  expect(f.write).not.toHaveBeenCalled();
  expect(f.vault.exists()).toBe(true);
});

it("flags only a different code for this account, without publishing or revealing either code", async () => {
  const old = { ...mine, code: "s".repeat(43) };
  const f = fixture([agent("Pine", old), agent("Ash", { ...other, code: old.code }), agent("Elm", mine)]);
  await f.host.resume();
  const view = await f.listing.read();
  expect(view.pages.filter(p => p.oldCode).map(p => p.label)).toEqual(["Pine"]);
  for (const code of [mine.code, old.code]) expect(JSON.stringify(view)).not.toContain(code);
  expect(f.calls).not.toContain("agents.setContact");
  expect(native.question).not.toHaveBeenCalled();
});
