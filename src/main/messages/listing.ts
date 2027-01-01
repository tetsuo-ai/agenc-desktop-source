import { randomUUID } from "node:crypto";
import { dialog, type BrowserWindow } from "electron";
import type { ListingPage, ListingView } from "../../shared/messageListing.js";
import { plainName } from "../../shared/strangersWords.js";
import type { MethodParams, MethodResult, PublicContact } from "../../vendor/agenc-wallet/protocol.js";
import type { WalletErrorShape } from "../../vendor/agenc-wallet/types.js";
import type { MarketHost } from "../market/marketHost.js";
import type { Session } from "./process.js";
import type { Identity } from "./vault.js";
import { publicContact } from "./publicContact.js";
import { ownCode } from "./contactCode.js";

export type ListingMarket = Pick<MarketHost, "state" | "call" | "walletInstance" | "hasMainnetWallet">;
type ListingState = Pick<Identity, "listed" | "listingCheck">;
type Profile = Omit<PublicContact, "code"> & ListingState & { session: Session; code?: string };
type Page = MethodResult<"agents.contact"> & { id: string; label: string; agent: string };
type Button = { page: Page; publish: boolean; code?: string; instance: ReturnType<ListingMarket["walletInstance"]> };
const fee = "The network fee is usually 0.000005 SOL.";
const locked = "Sign in to Messages and unlock your account first.";
const offline = "Could not check the marketplace. Check your connection and try again.";
const changed = "The page changed. Check it before trying again.";
const notInFront = "Nothing changed because AgenC was not in front. Try again.";
const unconfirmed = "Change not confirmed. Check again before making another change.";
const inUse = "This field is in use. AgenC will leave the other text alone.";
const empty = (notice?: string): ListingView => ({ pages: [], notice });
const same = (a: PublicContact | null, b: PublicContact | Profile | null) =>
  a?.name === b?.name && a?.account === b?.account && a?.code === b?.code;
const sameEntry = (a: Page, b: Page) => a.id === b.id && a.agent === b.agent && a.label === b.label && same(a.contact, b.contact);

function awaitingReadback(me: Profile, pages?: Page[]) {
  const check = me.listingCheck;
  if (!check || check.until <= Date.now()) return false;
  const expected = check.publishing ? { ...me, name: check.name ?? me.name, code: check.code ?? me.code } : null;
  return !pages?.some(p => p.agent === check.agent && !p.inUse && same(p.contact, expected));
}

function removalDetail(entries: Page[]) {
  if (!entries.length) return "";
  return "AgenC will remove your public Messages name, account ID and contact code from the marketplace first.\n" +
    entries.map(page => `@${page.contact!.name} on “${page.label}”. ${fee}`).join("\n") +
    "\nThe entries stay in the public history.\n\n";
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}

function contact(me: Profile) {
  return me.code ? publicContact({ name: me.name, account: me.account, code: me.code }) : null;
}

async function canPublish(me: Profile) {
  if (!contact(me) || await ownCode(me.session) !== me.code) return false;
  const status = await me.session.call("status") as { status?: string };
  if (status?.status !== "online") return false;
  const settings = await me.session.call("account_settings") as { nicknames?: unknown };
  return Array.isArray(settings?.nicknames) && settings.nicknames.includes(me.name);
}

async function signedIn(me: Profile) {
  const account = await me.session.call("account") as { id?: string; login_name?: string; is_removed?: boolean };
  return account?.id === me.account && account.is_removed === false && account.login_name === me.name;
}

async function question(parent: BrowserWindow, me: Profile, { page, publish }: Button, signal: AbortSignal, focused: () => boolean) {
  const result = await dialog.showMessageBox(parent, {
    type: "question", title: "AgenC Messages", buttons: ["Cancel", publish ? "Let others find me" : "Remove"],
    defaultId: 0, cancelId: 0, noLink: true, signal,
    message: publish
      ? `Show your Messages name @${me.name} on the marketplace page for “${page.label}”?`
      : `Remove the Messages entry for @${page.contact!.name} from the marketplace page for “${page.label}”?`,
    detail: publish
      ? (page.contact ? `This replaces the entry for @${page.contact.name}.\n\n` : "") +
        "Anyone can see your Messages account ID and contact code, this agent's wallet, what it holds, its services and its finished jobs. " +
        "You can remove the entry later. It stays in the public history.\n\n" + fee
      : "This removes the name, account ID and contact code from the page. They stay in the public history.\n\n" + fee,
  });
  if (result.response !== 1) return false;
  // A native sheet can return before focus comes back to the window.
  for (let i = 0; i < 50 && !signal.aborted && !parent.isDestroyed() && !focused(); i++) await wait(40, signal);
  return !signal.aborted && focused();
}

/** One owner in the main process. A button refers to one checked registration,
 * its previous value and this unlock. No caller supplies a name or an account. */
export class MessageListing {
  private buttons = new Map<string, Button>();
  private lifetime = new AbortController();
  private reading?: Promise<ListingView>;
  private view: ListingView = empty(locked);
  private retry?: NodeJS.Timeout;
  private saving = false;

  constructor(private readonly market: ListingMarket, private readonly profile: () => Profile | undefined,
    private readonly save: (changes: ListingState, signatureFor?: string) => void, private readonly notify: (view: ListingView) => void,
    private readonly deleting: () => boolean) {}

  get busy() { return this.saving; }
  get refreshing() { return this.reading; }

  lock() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    clearTimeout(this.retry);
    this.reading = undefined;
    this.buttons.clear();
    this.notify(this.view = empty(locked));
  }

  private checkLater() {
    const { signal } = this.lifetime;
    clearTimeout(this.retry);
    const until = this.profile()?.listingCheck?.until;
    if (!until || until <= Date.now()) return;
    this.retry = setTimeout(async () => {
      if (signal.aborted) return;
      if (this.deleting() || this.saving) return this.checkLater();
      const view = await this.read();
      if (!signal.aborted) this.notify(view);
    }, Math.min(10_000, until - Date.now()));
  }

  private ready() {
    const { network, status } = this.market.state;
    return network === "mainnet" && status === "ready" && !!this.market.walletInstance();
  }

  // An unopened Market is not proof that there are no registered agents.
  private noMarket(me: Profile) {
    return this.market.state.status === "off" && !me.listed && !awaitingReadback(me) && !this.market.hasMainnetWallet;
  }

  private async call<K extends "overview" | "agents.contact" | "agents.setContact">(method: K, params: MethodParams<K>, allowed?: () => boolean) {
    // A disconnected wallet can leave a call outstanding. End its authority
    // to dispatch, but keep the sealed readback for any write already sent.
    let live = true;
    let timer: NodeJS.Timeout | undefined;
    try {
      const answer = await Promise.race([
        this.market.call(method, params, allowed && (() => live && allowed())),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error()), method === "agents.setContact" ? 60_000 : 10_000);
        }),
      ]);
      if (!answer.ok) throw answer.error;
      return answer.result as MethodResult<K>;
    } finally {
      live = false;
      clearTimeout(timer);
    }
  }

  private async page(id: string, label: string): Promise<Page | undefined> {
    let result;
    try { result = await this.call("agents.contact", { agentId: id }); }
    catch (e) {
      if ((e as { code?: string })?.code === "AGENT_NOT_REGISTERED") return;
      throw e;
    }
    if (result.agent === null) return;
    if (typeof result.agent !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(result.agent) ||
        typeof result.inUse !== "boolean") throw Error();
    const entry = result.inUse ? null : publicContact(result.contact);
    return { id, label, agent: result.agent, changeableAt: result.changeableAt,
      contact: entry, inUse: result.inUse || (result.contact !== null && !entry) };
  }

  private async pages(me: Profile) {
    const { signal } = this.lifetime;
    const instance = this.market.walletInstance();
    if (!this.ready()) throw Error();
    const { agents, network } = await this.call("overview", { localOnly: true });
    if (network !== "mainnet") throw Error();
    const pages: Page[] = [];
    for (const { id, name } of agents) {
      if (this.profile()?.session !== me.session || instance !== this.market.walletInstance()) throw Error();
      const page = await this.page(id, plainName(name).slice(0, 80) || id);
      if (page) pages.push(page);
    }
    const latest = this.profile();
    if (signal.aborted || !this.ready() || instance !== this.market.walletInstance() || latest?.session !== me.session) throw Error();
    const labels = pages.map(p => p.label);
    for (const page of pages) {
      if (labels.indexOf(page.label) !== labels.lastIndexOf(page.label)) page.label += ` (${page.id})`;
    }
    return pages;
  }

  private async scan(me: Profile) {
    const pages = await this.pages(me);
    const latest = this.profile();
    if (latest?.session !== me.session) throw Error();
    // A failed or partial scan says nothing about an entry on another page.
    const listed = pages.some(p => me.code ? same(p.contact, me) : p.contact?.account === me.account && !!latest.listed);
    const checked = latest.listingCheck && !awaitingReadback({ ...latest, code: me.code }, pages);
    if (checked || listed !== !!latest.listed) this.save({ listed, ...(checked && { listingCheck: undefined }) });
    return pages;
  }

  read(): Promise<ListingView> {
    if (this.saving || this.deleting()) return Promise.resolve(this.view);
    if (this.reading) return this.reading;
    const signal = this.lifetime.signal;
    this.reading = this.load().finally(() => { if (!signal.aborted) this.reading = undefined; });
    return this.reading;
  }

  private async load(notice?: string): Promise<ListingView> {
    clearTimeout(this.retry);
    this.buttons.clear();
    const me = this.profile();
    if (!me) return this.view = empty(locked);
    if (this.noMarket(me)) return this.view = empty();
    const instance = this.market.walletInstance();
    try {
      if (!await signedIn(me)) return this.view = empty(locked);
      let missing = "";
      me.code = await ownCode(me.session).catch((e: Error) => { missing = e.message; return undefined; });
      const pages = await this.scan(me);
      // Removing an entry needs no nickname lookup.
      const publishable = pages.every(p => p.inUse || same(p.contact, me)) || await canPublish(me).catch(() => false);
      if (this.profile()?.session !== me.session || this.deleting()) return empty(locked);
      if (instance !== this.market.walletInstance()) throw Error();
      const checking = this.profile()?.listingCheck;
      if (checking) this.checkLater();
      const rows = pages.map((page): ListingPage => {
        const { id, label, contact } = page;
        const state = page.inUse ? "inUse" : !contact ? "off" : same(contact, me) ? "public" : "other";
        const key = (publish: boolean) => {
          if (checking) return;
          const key = randomUUID();
          this.buttons.set(key, { page, publish, instance, code: me.code });
          return key;
        };
        return { id, label, state, name: contact?.name,
          ...(me.code && contact?.account === me.account && contact.code !== me.code && { oldCode: true }),
          publish: publishable && (state === "off" || state === "other") ? key(true) : undefined,
          remove: contact ? key(false) : undefined };
      });
      if (notice === unconfirmed || (notice === inUse && pages.some(p => p.inUse))) notice = undefined;
      return this.view = { pages: rows, notice: checking ? unconfirmed :
        notice ?? (!me.code ? missing : !publishable ? "Connect to Messages and check your public name." :
          rows.some(row => row.oldCode) ? "Buyers cannot reach you through an old code. Choose Replace on this computer." : undefined) };
    } catch {
      if (this.profile()?.session !== me.session) return empty(locked);
      if (awaitingReadback(me)) {
        this.checkLater();
        return this.view = empty(unconfirmed);
      }
      return this.view = { ...empty(notice ?? offline), waitingForMarket: ["off", "starting"].includes(this.market.state.status) };
    }
  }

  async press(key: unknown, parent: BrowserWindow, focused: () => boolean): Promise<ListingView> {
    const me = this.profile();
    const button = typeof key === "string" && this.buttons.get(key);
    if (!button || !me || this.saving || this.reading || this.deleting() || !focused()) return this.view;
    this.buttons.clear();
    const { page, publish, instance } = button;
    me.code = button.code;
    const { signal } = this.lifetime;
    const allowed = () => !signal.aborted && focused() && !this.deleting() && this.ready() &&
      instance === this.market.walletInstance() && this.profile()?.session === me.session;
    this.saving = true;
    try {
      if (!allowed()) return await this.load();
      if ((publish && !await canPublish(me)) || !await signedIn(me) || !allowed() ||
          !await question(parent, me, button, signal, focused)) return signal.aborted ? empty(locked) : await this.load();
      if (!allowed()) return signal.aborted ? empty(locked) : await this.load();
      const progress = (retryAt?: number) => this.notify(this.view = { ...this.view, busy: true, notice: undefined, retryAt });
      progress();
      const notice = await this.change(me, page, publish, allowed, focused, progress);
      return signal.aborted ? empty(locked) : await this.load(notice);
    } catch {
      return signal.aborted ? empty(locked) : await this.load(offline);
    } finally {
      this.saving = false;
      if (!signal.aborted) this.notify(this.view);
      else if (this.profile()) void this.read();
    }
  }

  private async change(me: Profile, page: Page, publish: boolean, allowed: () => boolean, focused: () => boolean,
      progress: (retryAt?: number) => void): Promise<string | undefined> {
    const { signal } = this.lifetime;
    let waited = false;
    const pause = async (until: number) => {
      if (waited || !Number.isFinite(until) || until - Date.now() > 65_000) throw Error();
      waited = true;
      progress(until);
      await wait(Math.max(0, until - Date.now()), signal);
      if (allowed()) progress();
    };
    const next = publish ? contact(me) : null;
    if (publish && !next) return locked;
    while (allowed()) {
      const current = (await this.scan(me)).find(p => p.id === page.id);
      if (current?.inUse) return inUse;
      if (!current || !sameEntry(current, page)) return changed;
      if (this.profile()?.listingCheck) return unconfirmed;
      if (current.changeableAt && current.changeableAt > Date.now()) {
        if (waited) return "The marketplace still needs a moment. Try again later.";
        await pause(current.changeableAt);
        continue;
      }
      if (!allowed() || (publish && !await canPublish(me)) || !await signedIn(me) || !allowed()) return focused() ? locked : notInFront;
      // Save only a readback check before dispatch. During the next two
      // minutes even a restart or account deletion must check this write.
      const listingCheck = { agent: current.agent, publishing: publish, until: Date.now() + 120_000,
        ...(next && { name: next.name, code: next.code }) };
      this.save({ listingCheck });
      try {
        await this.call("agents.setContact", { agentId: page.id, expected: page.contact, contact: next }, allowed);
      } catch (e) {
        const error = e as WalletErrorShape;
        if (error?.code === "CONTACT_UNCONFIRMED" && error.signature)
          this.save({ listingCheck: { ...listingCheck, signature: error.signature } }, me.account);
        if (signal.aborted) return locked;
        const refused = error?.code && !["NETWORK", "CONTACT_UNCONFIRMED", "INTERNAL"].includes(error.code);
        if (refused) this.save({ listingCheck: undefined });
        if (error?.code === "CONTACT_TOO_SOON" && !waited && error.retryAt && allowed()) {
          await pause(error.retryAt);
          continue;
        }
        if (error?.code === "CONTACT_FIELD_IN_USE") return inUse;
        if (error?.code === "CONTACT_CHANGED" || error?.code === "AGENT_NOT_REGISTERED") return changed;
        if (refused) return "Could not save this change. Check Market and try again.";
      }
      // A receipt, even one containing the requested name, isn't a readback.
      for (const delay of [0, 1500]) {
        if (delay) await wait(delay, signal);
        if (signal.aborted) return locked;
        const read = await this.page(page.id, page.label).catch(() => undefined);
        if (read?.agent === page.agent && !read.inUse && same(read.contact, next)) return;
      }
      return unconfirmed;
    }
    return focused() ? changed : notInFront;
  }

  /** The deletion sheet is the sole approval for this exact set of removals.
   * Previewing it must not change the sealed profile. */
  async removeAll(focused: () => boolean, confirm: (detail: string) => Promise<boolean>): Promise<"done" | "cancelled" | "unconfirmed"> {
    const me = this.profile();
    if (this.saving) return "cancelled";
    if (!me || this.noMarket(me)) return await confirm("") ? "done" : "cancelled";
    const instance = this.market.walletInstance();
    const allowed = () => focused() && this.profile()?.session === me.session && this.ready() &&
      this.market.walletInstance() === instance;
    me.code = await ownCode(me.session).catch(() => undefined);
    const pages = await this.pages(me).catch(() => undefined);
    if (!pages || awaitingReadback(me, pages)) {
      if (!me.listed && !awaitingReadback(me)) return await confirm("") ? "done" : "cancelled";
      const reason = pages ? "AgenC is still checking a change to your public Messages name." : "AgenC could not check the marketplace.";
      return await confirm(reason + " Your name may stay public.\n\n") ? "unconfirmed" : "cancelled";
    }
    const owned = (p: Page) => p.contact?.account === me.account;
    let entries = pages.filter(owned);
    for (;;) {
      if (!await confirm(removalDetail(entries))) return "cancelled";
      try {
        if (!allowed()) return "unconfirmed";
        const current = (await this.scan(me)).filter(owned);
        if (this.profile()?.listingCheck) return "unconfirmed";
        if (current.some(p => !entries.some(entry => sameEntry(entry, p)))) {
          entries = current;
          continue;
        }
        for (const page of current) {
          if (!allowed()) return "unconfirmed";
          const reason = await this.change(me, page, false, allowed, focused, () => {});
          if (reason === changed && allowed()) break;
          if (reason) return "unconfirmed";
        }
        if (!current.length) return "done";
        entries = (await this.scan(me)).filter(owned);
        if (this.profile()?.listingCheck) return "unconfirmed";
        if (!entries.length) return "done";
        if (entries.every(p => current.some(entry => sameEntry(entry, p)))) return "unconfirmed";
      } catch { return "unconfirmed"; }
      finally {
        if (this.profile()?.listingCheck) this.checkLater();
      }
    }
  }
}
