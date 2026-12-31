import { PurchaseRecovery, PurchaseSetAside } from "./PurchaseRecovery.js";
import { usePurchaseJournal } from "./purchaseJournal.js";
import { PostedLine, usePostList } from "./ReadyToPost.js";
import { Availability, ListingInquiry, type InquiryClient } from "./ListingInquiry.js";
import { InquiryCheckout } from "./InquiryCheckout.js";
import type { ListingAgreement } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import type { AgentView, JobView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { exactAmount } from "../../../../vendor/agenc-wallet/format.js";
import { matchesDisplayedHire, sameHireQuote } from "./displayedHire.js";
import { besideTryAgain, MarketError, marketCall, marketDollars, timeAgo, useNow, whenMarketShown } from "../../market.js";
import type { HireForm, PostRequestForm } from "./MarketHire.js";
import { MarketTicker } from "./MarketTicker.js";
import { ServiceSummary, ServiceDetails, ServiceMeta, categoryLabel, hireable } from "./ServiceDetails.js";
import { ServiceIdentity } from "./ServiceIdentity.js";
import { MessageSeller, useSellers } from "./MessageSeller.js";
import { ServiceFilters } from "./ServiceFilters.js";
import { MarketSelect, Report, useFocusBack } from "./parts.js";
import { SERVICES_PAGE } from "./discoveryPages.js";
import { HIRE_STALE_MS, type ServiceSearch } from "./useServices.js";

export interface ServiceBrowserProps {
  readonly shown?: boolean;
  readonly inquiryFor?: (agentId: string) => InquiryClient;
  /** The public list is available before a wallet is attached. */
  readonly walletScope: string | null;
  readonly search: ServiceSearch;
  readonly agents: readonly AgentView[];
  readonly main?: WalletOverview["main"];
  readonly chatAgentId: string | null;
  readonly offline?: boolean;
  readonly rpcBusy?: boolean;
  /** What posting a request from the balance costs on top of its reward; null until known. */
  readonly usdcEnabled?: boolean;
  readonly postCost: WalletOverview["postCost"];
  /** A hire or a request went through: show the job. */
  readonly onHired: (job: JobView) => void;
  readonly onJobs?: () => void;
  readonly refresh: () => void;
}

export function ServiceBrowser({ shown = true, offline, rpcBusy, usdcEnabled, walletScope, search, main, agents, chatAgentId, onHired, onJobs, refresh, Hire, Post, inquiryFor, supportsListingAgreement }: ServiceBrowserProps & {
  Hire: ComponentType<Parameters<typeof HireForm>[0] & { listingAgreement?: ListingAgreement }>;
  supportsListingAgreement?: boolean;
  Post: typeof PostRequestForm;
}) {
  inquiryFor ??= walletScope?.startsWith("mainnet:") ? connectedInquiries : undefined;
  const journal = usePurchaseJournal(walletScope);
  const [agreement, selectAgreement] = useState<ListingAgreement>();
  const [openListing, setOpenListing] = useState<string | null>(null);
  /** The row whose "Hire" was pressed, and where it stood on the screen then. */
  const opened = useRef<{ row: HTMLElement; top: number; cancelled?: true } | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const filterCount = Object.keys(search.filters).length;
  const navigationFilters = {
    ...(search.filters.maxPriceCents !== undefined ? { maxPriceCents: search.filters.maxPriceCents } : {}),
    ...(search.filters.state ? { state: search.filters.state } : {}),
  };
  const viewListing = (id: string) => {
    search.setFilters(navigationFilters);
    search.setQuery(id);
    opened.current = null;
    setOpenListing(journal ? id : null);
    setShowFilters(false);
  };
  const viewProvider = (provider: string) => {
    search.setFilters({ ...navigationFilters, provider });
    search.setQuery("");
    setOpenListing(null);
    setShowFilters(false);
  };
  /** The request form, open with what the person had typed so far. */
  const [posting, setPosting] = useState<string | null>(null);
  const list = usePostList(walletScope, shown && !journal?.pending, journal, refresh, saved => {
    journal?.postMoved(saved);
    setPosting("");
  }, !!offline || !!rpcBusy);
  const hasPost = journal?.hasPost || list?.hasUnposted || !!list?.pending;
  useEffect(() => {
    // A search can prefill the form once. After a decision only the saved
    // fields, if any, can open it again.
    if (journal?.pending) {
      setPosting(null);
      setOpenListing(null);
    } else if (hasPost && shown) return whenMarketShown(() => setPosting(""));
  }, [hasPost, journal?.pending, shown]);
  const post = (text: string): void => {
    setOpenListing(null);
    setPosting(text);
  };
  const { services, total, fee, loading, loadingMore, error, query, hold, readAt } = search;
  const sellers = useSellers(shown && !offline && !walletScope?.startsWith("sandbox:") ? services : null);
  // An open row is not read again underneath the person: its hire form stays where it is (0.1.23).
  useLayoutEffect(() => {
    hold(openListing);
    return () => hold(null);
  }, [hold, openListing]);
  // The form is far taller than its row. Without this, the list stands at other services after Cancel.
  useLayoutEffect(() => {
    const from = opened.current;
    if (!from?.cancelled) return;
    opened.current = null;
    const panel = from.row.closest(".market-workspace-panel");
    if (panel) panel.scrollTop += from.row.getBoundingClientRect().top - from.top;
  }, [openListing]);
  const keep = useFocusBack(loadingMore);
  const now = useNow(15_000);
  const feeText = marketDollars(fee);
  const asked = query.trim();
  const own = new Map(
    agents.flatMap((agent) =>
      agent.earn.offers.flatMap((offer) => (offer.listing ? [[offer.listing, agent] as const] : [])),
    ),
  );

  const controls = (
    <>
      <div className="market-hire-top">
        <div className="market-search">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="7" cy="7" r="4.6" />
            <path d="m10.5 10.5 3.2 3.2" />
          </svg>
          <input type="search" aria-label="Search what is on offer" placeholder="Search by words or service ID"
            value={query} spellCheck={false} autoComplete="off" onChange={(event) => search.setQuery(event.target.value)} />
          {loading && <MarketTicker className="market-search-ticker" text="searching" />}
        </div>
        <button type="button" className="market-button" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
            <path d="M2 5h6m4 0h2M2 11h2m4 0h6" />
            <circle cx="10" cy="5" r="2" /><circle cx="6" cy="11" r="2" />
          </svg>
          {filterCount ? `Filters (${filterCount})` : "Filters"}
        </button>
        {posting === null && (
          <button type="button" className="market-button market-button-primary" disabled={!journal || !!journal.pending} onClick={() => post("")}>Post a request</button>
        )}
      </div>
      {showFilters && <ServiceFilters filters={search.filters} apply={(filters) => {
        search.setFilters(filters);
        setShowFilters(false);
      }} />}
    </>
  );
  if (walletScope && journal?.pending) {
    const id = journal.pending;
    return <>{controls}<PurchaseRecovery key={id} shown={shown} scope={walletScope} id={id} keep={() => journal.keep(id)} finish={async (job, unfunded) => {
      await journal.clear(id, unfunded);
      if (job) onHired(job);
    }} /></>;
  }
  return (
    <>
      {controls}
      {walletScope && journal?.checks.map(check => <PurchaseSetAside key={check.id} check={check} shown={shown}
        scope={walletScope} finish={async job => {
          await journal.finishCheck(check.id);
          if (job) onHired(job);
        }} />)}
      {list && <PostedLine list={list} onJobs={onJobs} />}
      {search.pending && <p className="market-muted" role="status">More services may match as their details load.</p>}
      {search.recordsUnavailable && <p className="market-muted" role="status">
        Some service records could not be checked. <button type="button" className="market-link" onClick={search.reload}>Search again</button>
      </p>}
      <div className="market-muted market-hire-note">
        <p>
          {feeText !== null
            ? `Job costs start at about ${feeText} on top of the price. Review the full quote before you hire.`
            : "Review the price, fees and payment terms before hiring."}
        </p>
        {/* The list could not be kept current (reads failing, the window away, a long look): it says how old it is.
            Its place is there from the start, so nothing moves when it does. */}
        <p className="market-hire-age">
          {services !== null && readAt !== null && now - readAt >= HIRE_STALE_MS && <>
            Updated {timeAgo(readAt, now)}. <button type="button" className="market-link" onClick={search.refreshNow}>Refresh</button>
          </>}
        </p>
      </div>
      {journal?.error && <p className="market-error" role="alert">{journal.retry ? besideTryAgain(journal.error) : journal.error}
        {journal.retry && <> <button type="button" className="market-link" onClick={journal.retry}>Try again</button></>}
      </p>}
      {posting !== null && journal?.ready && list && (
        <Post main={main} offline={offline} rpcBusy={rpcBusy} usdcEnabled={usdcEnabled} key={journal.epoch + ":" + list.formVersion} list={list} initial={posting} form={journal.form("post")} shown={shown} paused={journal.busy}
          confirm={(_id, revision, press) => journal.confirm(press, "post", revision)} refresh={refresh} onCancel={() => setPosting(null)}
          onPosted={(job) => {
            setPosting(null);
            onHired(job);
          }} />
      )}

      {error !== null && (
        <div className="market-warn" role="alert">{besideTryAgain(error)} <button type="button" className="market-link" onClick={search.reload}>Try again</button></div>
      )}
      {error !== null && services === null ? null : services === null ? (
        <ul className="market-services" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <li key={index} className="market-service market-skeleton" />
          ))}
        </ul>
      ) : services.length === 0 ? (
        <div className="market-empty">
          <p>
            {asked.length > 0
              ? `Nothing on offer matches "${asked}". Try fewer or other words.`
              : filterCount ? "No services match these filters." : "Nothing is on offer right now. Check back in a while."}
          </p>
          {(asked.length > 0 || filterCount > 0) && (
            <div className="market-actions">
              <button type="button" className="market-button" onClick={() => { search.setQuery(""); search.setFilters({}); setShowFilters(false); }}>Show everything</button>
              {posting === null && asked.length > 0 && (
                <button type="button" className="market-button market-button-primary" disabled={!journal} onClick={() => post(asked)}>Post a request</button>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
        {(asked.length > 0 || filterCount > 0) && (
          <p className="market-muted market-hire-count" role="status">
            {total === 1 ? "1 service matches." : `${total} services match.`}
          </p>
        )}
        <ul className="market-services">
          {services.map((service) => {
            const slot = "hire:" + service.listing;
            const confirmHire: Parameters<typeof HireForm>[0]["confirm"] | undefined = journal ? (id, revision, press) =>
              journal.confirm(press, slot, revision, async () => {
                const result = await marketCall("approvals.outcome", { approvalId: id }).catch(error => {
                  // This was only a listing check. A failed read leaves Refresh available.
                  throw new Error(error instanceof Error ? error.message : "The listing could not be checked.");
                });
                if (result.status !== "pending" || !result.approval || !matchesDisplayedHire(service, result.approval) ||
                    !sameHireQuote(press.quote, result.approval)) {
                  search.reload();
                  throw new MarketError("PRICE_CHANGED", "The listing terms changed. Refresh the quote and review the payout.");
                }
              }) : undefined;
            const open = openListing === service.listing;
            const selected = open && agreement?.question.message.listing === service.listing ? agreement : undefined;
            const buyer = selected && agents.find(a => a.address === selected.question.message.buyer);
            const owner = own.get(service.listing) ?? null;
            const report = walletScope?.startsWith("mainnet:") && !owner && !agents.some(agent => agent.address === service.provider)
              ? <Report kind="service" address={service.listing} /> : null;
            const category = categoryLabel(service.category);
            const inquiries = open && inquiryFor && agents.length > 0
              ? <ProviderQuestions service={service} agents={agents} preferred={chatAgentId} inquiryFor={inquiryFor} selected={selectAgreement} />
              : null;
            return (
              <li key={service.listing} className={`market-service${open ? " open" : ""}`}>
                <div className="market-service-row">
                  <div className="market-service-main">
                    <span className="market-service-name">
                      <strong>{service.name}</strong>
                      {owner !== null && <span className="market-chip">offered by {owner.name}</span>}
                      {owner === null && category !== null && <span className="market-chip market-chip-quiet">{category}</span>}
                    </span>
                    {/* Opened, the whole description is right below; the short one would only repeat its start. */}
                    {!open && <ServiceSummary service={service} />}
                    <ServiceMeta service={service} open={open} />
                    {!owner && <MessageSeller seller={sellers.get(service.provider)} agents={agents} />}
                    {/* The listing's address only behind Details (rt6 tester A 2e: "ID 97f1ZFH…SktS6" in the open). */}
                    <details className="market-details market-id-details"><summary>Details</summary>
                    <button type="button" className="market-link market-id" aria-label={`Open ${service.name} on the marketplace`}
                      title={service.listing} onClick={() => viewListing(service.listing)}>ID {service.listing.slice(0, 7)}…{service.listing.slice(-5)}</button>
                    {!open && report}
                    </details>
                  </div>
                  <div className="market-service-side">
                    <span className="market-service-price">{marketDollars(service.price) ?? exactAmount(service.price)}</span>
                    {service.deliverySecs === null && <span className="market-muted">{owner
                      ? "Set a delivery period on Home so buyers can hire this service."
                      : "The seller must set a delivery period before you can hire this service."}</span>}
                    <button type="button" className={`market-button${open ? "" : " market-button-primary"}`} aria-expanded={open}
                      disabled={!journal && hireable(service) && !open} onClick={event => {
                        const row = event.currentTarget.closest("li");
                        opened.current = open || !row ? null : { row, top: row.getBoundingClientRect().top };
                        selectAgreement(undefined);
                        setOpenListing(open ? null : service.listing);
                      }}>
                      {open ? "Close" : hireable(service) ? "Hire" : "View details"}
                    </button>
                  </div>
                </div>
                {open && !hireable(service) && <div className="market-hire-form">
                  {service.state && service.state !== "active" && <p className="market-muted">This listing is {service.state}.</p>}
                  <ServiceDetails service={service} inquiries={inquiries} /><ServiceIdentity service={service} onProvider={viewProvider} report={report} />
                </div>}
                {open && journal?.ready && confirmHire && hireable(service) && (selected && buyer && !supportsListingAgreement
                  ? <InquiryCheckout agreement={selected} service={service} inquiries={inquiries} buyer={buyer} maxPriceCents={search.filters.maxPriceCents}
                      key={journal.epoch} shown={shown} paused={journal.busy || !!list?.posting} form={journal.form(slot)}
                      confirm={confirmHire} onHired={onHired} /> :
                  <Hire main={main} offline={offline} rpcBusy={rpcBusy}
                    key={journal.epoch}
                    form={journal.form(slot)}
                    shown={shown}
                    paused={journal.busy || !!list?.posting}
                    inquiries={inquiries}
                    report={report}
                    listingAgreement={selected}
                    service={service}
                    maxPriceCents={search.filters.maxPriceCents}
                    onListing={viewListing}
                    onProvider={viewProvider}
                    confirm={confirmHire}
                    payers={selected && buyer ? [buyer] : agents.filter((agent) => agent.id !== owner?.id)}
                    chatAgentId={chatAgentId}
                    refresh={refresh}
                    onCancel={() => {
                      if (opened.current) opened.current.cancelled = true;
                      setOpenListing(null);
                    }}
                    onHired={(job) => {
                      setOpenListing(null);
                      onHired(job);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
        {search.nextOffset < total && (
          <div className="market-more">
            <button type="button" className="market-button" disabled={loadingMore} onClick={event => { keep(event); search.more(); }}>
              {loadingMore ? "Loading…" : `Show ${Math.min(SERVICES_PAGE, total - search.nextOffset)} more`}
            </button>
            <span className="market-muted">Showing {services.length} of {total}</span>
          </div>
        )}
        </>
      )}
      <p className="market-muted market-hire-tip">
        You can also just ask in a chat. For example: find someone to write a haiku about my garden.
      </p>
    </>
  );
}

function connectedInquiries(agentId: string): InquiryClient {
  return {
    async read(identity) {
      const response = await window.agenc.marketCall("listings.inquiries", { listing: identity.listing });
      if (!response.ok) throw new Error(response.error.message);
      return response.result as Awaited<ReturnType<InquiryClient["read"]>>;
    },
    async post(message) {
      if (message.kind === "availability") throw new Error("Only the serving host reports availability.");
      const response = await window.agenc.marketCall("listings.message", { agentId, message });
      if (!response.ok) throw new Error(response.error.message);
      return response.result;
    },
  };
}

function ProviderQuestions({ service, agents, preferred, inquiryFor, selected }: {
  service: import("../../../../vendor/agenc-wallet/types.js").ServiceView;
  agents: readonly AgentView[]; preferred: string | null;
  inquiryFor: (agentId: string) => InquiryClient;
  selected: (agreement: ListingAgreement | undefined) => void;
}) {
  const [buyerId, setBuyer] = useState(preferred ?? agents[0]?.id ?? "");
  const buyer = agents.find(a => a.id === buyerId) ?? agents[0];
  const client = useMemo(() => buyer && inquiryFor(buyer.id), [buyer?.id, inquiryFor]);
  const [saved, setSaved] = useState("");
  const [identity, setIdentity] = useState(service.availability?.identity);
  useEffect(() => {
    let active = true;
    if (!identity) marketCall("market.find", { query: service.listing, limit: 1 }).then(page => {
      if (active) setIdentity(page.services.find(row => row.listing === service.listing)?.availability?.identity);
    }).catch(() => {});
    return () => { active = false; };
  }, [service.listing, identity]);
  if (!identity || !client || !buyer) return <Availability heartbeat={service.availability?.heartbeat ?? null} lastReport={service.lastReport} />;
  return <div className="market-inquiries">
    {agents.length > 1 && <div className="market-field market-field-row">
      <span>Inquiry account</span>
      <MarketSelect ariaLabel="Inquiry account" value={buyer.id} options={agents.map(a => ({ value: a.id, label: a.name }))}
        onChange={id => { selected(undefined); setBuyer(id); }} />
    </div>}
    {buyer.address === identity.provider && <div className="market-inline" role="group" aria-label="Public inquiries">
      <span className="market-label">Public inquiries</span>
      {[true, false].map(enabled => <button type="button" className="market-button" key={String(enabled)} onClick={async () => {
        try {
          const result = await window.agenc.marketCall("listings.preferences", { agentId: buyer.id, listing: identity.listing, inquiries: enabled });
          setSaved(result.ok ? "Preference saved for the next room check." : result.error.message);
        } catch { setSaved("The preference could not be saved."); }
      }}>{enabled ? "Accept public questions" : "Pause new questions"}</button>)}
      <p className={saved ? "market-muted" : "market-sr"} role="status">{saved}</p>
    </div>}
    <ListingInquiry identity={identity} address={buyer.address} client={client} snapshot={service.availability?.heartbeat} lastReport={service.lastReport}
      hireable={hireable(service)} onSelect={selected} />
  </div>;
}
