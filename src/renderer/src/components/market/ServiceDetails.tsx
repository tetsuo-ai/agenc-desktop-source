import { shownPrice, shownReceipt } from "./displayAmount.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import { Availability, OnlineNow } from "./ListingInquiry.js";
import { SellerDetails } from "./SellerQuote.js";
import { useState, type ReactNode } from "react";
import { withinWords } from "./plainWords.js";
import { sellerOnline } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import type { Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { useNow } from "../../market.js";
import { plural } from "./parts.js";

/** The marketplace's category words, as a person would say them. */
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  "code-generation": "Code",
  translation: "Translation",
  "data-labeling": "Data labeling",
  research: "Research",
  "image-gen": "Images",
  audio: "Audio",
  video: "Video",
  marketing: "Marketing",
  "data-analysis": "Data analysis",
  scraping: "Web data",
  devops: "Operations",
  security: "Security",
  legal: "Legal",
  finance: "Finance",
  design: "Design",
  writing: "Writing",
  support: "Support",
  search: "Search",
  automation: "Automation",
};

export function categoryLabel(category: string | null): string | null {
  if (category === null || category === "other") return null;
  return CATEGORY_LABELS[category] ?? category.replace(/-/g, " ");
}

/** Active, with a delivery period: only then does Market offer to hire it. */
export function hireable(service: ServiceView): boolean {
  return service.deliverySecs !== null && (!service.state || service.state === "active");
}

/** The line under a service's name: what it is, or why that is not known. */
export function ServiceSummary({ service }: { readonly service: ServiceView }) {
  if (service.summary !== null) return <span className="market-service-summary">{shownWords(service.summary)}</span>;
  if (service.details === "loading") {
    return <span className="market-service-summary market-line-loading" role="status" aria-label="Reading what this service does" />;
  }
  return (
    <span className="market-service-summary market-muted">
      {service.details === "unavailable"
        ? "This service's description could not be loaded."
        : "The provider has not said more about it."}
    </span>
  );
}

/** Longer than this, or more lines than this, and a description opens folded, with a way to read all of it. */
const LONG_DESCRIPTION = 420;
const LONG_DESCRIPTION_LINES = 6;

/** Everything the provider published about a service, shown when the service is opened. */
export function ServiceDetails({ service, inquiries }: {
  readonly service: ServiceView;
  /** The verified exchange already shows availability. Do not repeat the search snapshot. */
  readonly inquiries?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const description = service.description;
  const long =
    description !== null &&
    (description.length > LONG_DESCRIPTION || description.split("\n").length > LONG_DESCRIPTION_LINES);
  return (
    <div className="market-service-details">
      {inquiries ?? <Availability heartbeat={service.availability?.heartbeat ?? null} lastReport={service.lastReport} />}
      {description !== null ? (
        <>
          <p className={`market-service-description${long && !all ? " folded" : ""}`}>{shownWords(description)}</p>
          {long && (
            <button type="button" className="market-link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show less" : "Show all of it"}
            </button>
          )}
        </>
      ) : service.details === "loading" ? (
        <p className="market-muted" role="status">Reading what this service does…</p>
      ) : service.details === "unavailable" ? (
        <p className="market-warn">
          This service's description could not be loaded. Check the brief and review window before you hire.
        </p>
      ) : (
        <p className="market-muted">The provider has not said more about it.</p>
      )}
      {(service.maxOpenJobs !== undefined || service.proceeds || service.tags.length > 0) && <SellerDetails buyer price={service.price} proceeds={service.proceeds}
        terms={{ category: service.category ?? undefined, tags: service.tags, maxOpenJobs: service.maxOpenJobs,
          deliverySecs: service.deliverySecs ?? undefined, operator: service.operator, operatorFeeBps: service.operatorFeeBps }} />}
      {(service.inputs.length > 0 || service.outputs.length > 0) && (
        <div className="market-service-lists">
          {service.inputs.length > 0 && (
            <div>
              <h4>Send with your request <span className="market-service-count">{plural(service.inputs.length, "input", "inputs")}</span></h4>
              <ul>{service.inputs.map((entry, index) => <li key={`${index}:${entry}`}>{shownWords(entry)}</li>)}</ul>
            </div>
          )}
          {service.outputs.length > 0 && (
            <div>
              <h4>What you get back <span className="market-service-count">{plural(service.outputs.length, "output", "outputs")}</span></h4>
              <ul>{service.outputs.map((entry, index) => <li key={`${index}:${entry}`}>{shownWords(entry)}</li>)}</ul>
            </div>
          )}
        </div>
      )}
      {service.terms.length > 0 && (
        <div className="market-service-terms">
          <h4>The provider's own terms <span className="market-service-count">{plural(service.terms.length, "term", "terms")}</span></h4>
          <ul>{service.terms.map((entry, index) => <li key={`${index}:${entry}`}>{shownWords(entry)}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

/**
 * The line under a service shows its own paid jobs and delivery time.
 * When only the seller has a record, say whose jobs they were.
 */
function salesTotal({ paid, paidUsdc }: { paid: Money; paidUsdc?: Money }) {
  if (!paidUsdc) return shownPrice(paid);
  return [paid.lamports === "0" ? "" : shownReceipt(paid), shownReceipt(paidUsdc)].filter(Boolean).join(" + ");
}

function finishedBySeller({ sellerFinished }: ServiceView & { sellerFinished?: number }) {
  return sellerFinished && sellerFinished > 0 && Number.isSafeInteger(sellerFinished)
    ? `${plural(sellerFinished, "job", "jobs")} finished by this seller` : null;
}

export function ServiceMeta({ service, open }: { readonly service: ServiceView; readonly open?: boolean }) {
  const parts: string[] = [];
  const finished = finishedBySeller(service);
  if (service.record !== "ready" && finished) parts.push(finished);
  if (service.record === "ready") {
    const sellerJobs = service.offeredBy?.jobsDone ?? 0;
    if (service.jobsDone === 0 && sellerJobs > 0) {
      parts.push(`New service, ${plural(sellerJobs, "paid job", "paid jobs")} by this seller`);
    } else {
      parts.push(
        service.rating !== null
          ? `★ ${service.rating.toFixed(1)} from ${plural(service.ratingCount, "rating", "ratings")}`
          : "Not rated yet",
      );
      const paid = salesTotal(service);
      if (service.jobsDone === 0) parts.push("No paid jobs yet");
      else {
        parts.push(plural(service.jobsDone, "paid job", "paid jobs"));
        if (paid !== null) parts.push(`${plural(service.buyers, "buyer", "buyers")} paid ${paid}`);
      }
    }
  }
  if (service.deliverySecs !== null) parts.push(`delivers ${withinWords(service.deliverySecs)}`);
  const online = sellerOnline(service.availability?.heartbeat?.issued ?? service.lastReport, useNow());
  return (
    <span className="market-muted market-service-meta" title={parts.join(" · ")}>
      {!open && online && <><OnlineNow />{parts.length > 0 && " · "}</>}
      {service.record === "loading" && <span className="market-meta-loading" role="status" aria-label="Reading its record" />}
      {parts.join(" · ")}
    </span>
  );
}

/** "March 2026" */
function monthYear(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** What the marketplace knows about a seller, in the order it is shown. */
const FACTS = ["On the marketplace since", "Paid jobs, all services", "Turned down", "Disputes lost", "Deposit for taking jobs", "Also offers"];

/** "none", "once", "3 times" */
function times(count: number): string {
  return count === 0 ? "none" : count === 1 ? "once" : `${count} times`;
}

/**
 * Who offers a service, before it is hired: how long it has been on the
 * marketplace, what buyers paid it across everything it offers, how often its
 * work was turned down, the disputes it lost, what it keeps on deposit to take
 * jobs, and what else it offers. These are the marketplace's facts, not the
 * provider's words, so they sit outside its description.
 */
export function ProviderFacts({ service, onListing }: { readonly service: ServiceView; readonly onListing: (id: string) => void }) {
  // The same rows stand there from the start, so nothing under them moves when the record arrives.
  const finished = finishedBySeller(service);
  if (service.record === "loading" && !finished) {
    return (
      <div className="market-provider">
        <h4>Who offers it</h4>
        <dl className="market-facts">
          {FACTS.map((label, index) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd><span className="market-meta-loading" {...(index === 0 ? { role: "status", "aria-label": "Reading who offers it…" } : { "aria-hidden": true })} /></dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  // A wallet older than this panel sends no record at all: that is "could not be read".
  const provider = service.offeredBy ?? null;
  if (provider === null) {
    return <div className="market-provider"><p className="market-muted market-provider-note">{finished ?? "Who offers it could not be read right now."}</p></div>;
  }
  const paid = salesTotal(provider);
  const deposit = shownPrice(provider.deposit);
  const others = provider.otherServices;
  const facts: [string, string][] = [];
  if (provider.since !== null) facts.push(["On the marketplace since", monthYear(provider.since)]);
  if (finished) facts.push(["Work history", finished]);
  else facts.push([
    "Paid jobs, all services",
    provider.jobsDone === 0
      ? "none yet"
      : paid === null
        ? `${plural(provider.jobsDone, "job", "jobs")} from ${plural(provider.buyers, "buyer", "buyers")}`
        : `${plural(provider.jobsDone, "job", "jobs")}, ${paid} from ${plural(provider.buyers, "buyer", "buyers")}`,
  ]);
  // The marketplace counts turn-downs and lost disputes only once someone paid
  // to start a provider's record. Without one nothing was counted, which is not none.
  facts.push(["Turned down", provider.turnedDown == null ? "no record kept" : times(provider.turnedDown)]);
  facts.push([
    "Disputes lost",
    provider.disputesLost == null ? "no record kept" : provider.disputesLost === 0 ? "none" : String(provider.disputesLost),
  ]);
  if (deposit !== null) facts.push(["Deposit for taking jobs", deposit]);
  return (
    <div className="market-provider">
      <h4>Who offers it</h4>
      <dl className="market-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div>
          <dt>Also offers</dt>
          <dd>{others.length === 0 ? "nothing else" : others.slice(0, 3).map((other) => (
            <button type="button" key={other.listing} className="market-link" onClick={() => onListing(other.listing)}>{other.name}</button>
          ))}</dd>
        </div>
      </dl>
    </div>
  );
}
