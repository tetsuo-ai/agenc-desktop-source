import { jobTitle } from "../../../../shared/jobTitle.js";
import { ListingInquiry, type InquiryClient } from "./ListingInquiry.js";
import { useEffect, useMemo, useState } from "react";
import type { DiscoveryPage, DiscoveryQuery } from "../../../../vendor/agenc-wallet/discovery.js";
import { formatMoney } from "../../../../vendor/agenc-wallet/format.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { useServices } from "./useServices.js";
import { ServiceFilters } from "./ServiceFilters.js";
import { MessageSeller, useSellers } from "./MessageSeller.js";
import { ServiceDetails, hireable } from "./ServiceDetails.js";

interface PublicTask {
  pda: string; title: string; reward_usd: string | null; reward_sol: string | null; reward_usdc?: string;
  deadline_utc: string | null; min_reputation: number; required_capabilities: string;
}
interface TaskPage { ok: boolean; message: string; tasks?: PublicTask[]; next_cursor?: string | null }
export interface PublicBrowserProps {
  readServices(query: DiscoveryQuery): Promise<DiscoveryPage>;
  readTasks(query: { cursor?: string }): Promise<TaskPage>;
  onSelectJob(task: string): void;
  onAskProvider?(service: ServiceView): void;
  readInquiries?: InquiryClient["read"];
  onSelectService(service: ServiceView): void;
}

/** F mounts this view before the first protected action, including on a secure-storage failure. */
export function PublicMarketBrowser({ readServices, readTasks, readInquiries, onSelectJob, onSelectService, onAskProvider }: PublicBrowserProps) {
  const publicClient = useMemo(() => readInquiries ? {
    read: readInquiries, post: async () => { throw new Error("Connect a buying account to ask."); },
  } : undefined, [readInquiries]);
  const [tab, setTab] = useState<"services" | "work">("services");
  const search = useServices(tab === "services", readServices);
  const sellers = useSellers(tab === "services" ? search.services : null);
  const [selected, select] = useState<string>();
  const [detail, setDetail] = useState<ServiceView>();
  const [detailError, setDetailError] = useState("");
  useEffect(() => {
    setDetail(undefined); setDetailError("");
    let active = true;
    if (selected) readServices({ query: selected, limit: 1 }).then(page => {
      if (!active) return;
      const row = page.services.find(r => r.listing === selected);
      if (row) setDetail(row); else setDetailError("This service is no longer available.");
    }).catch(() => { if (active) setDetailError("The current service details could not be read."); });
    return () => { active = false; };
  }, [selected, readServices]);
  return <section aria-label="Public marketplace">
    <nav aria-label="Marketplace"><button type="button" aria-pressed={tab === "services"} onClick={() => setTab("services")}>Services</button>
      <button type="button" aria-pressed={tab === "work"} onClick={() => setTab("work")}>Available tasks</button></nav>
    {tab === "services" ? <>
      <input type="search" aria-label="Search services" value={search.query} onChange={e => { select(undefined); search.setQuery(e.target.value); }} />
      <ServiceFilters filters={search.filters} apply={filters => { select(undefined); search.setFilters(filters); }} />
      {search.error && <p role="alert">{search.error} <button onClick={search.reload}>Restart search</button></p>}
      {search.pending && <p>More matches may appear as details load.</p>}
      {search.recordsUnavailable && <p>Some provider records could not be checked.</p>}
      {search.loading && <p role="status">Reading services…</p>}
      {search.services?.length === 0 && <p>No services match.</p>}
      <ul>{search.services?.map(row => <li key={row.listing}>
        <button type="button" onClick={() => select(row.listing)}>{row.name}</button> {formatMoney(row.price)}
        <MessageSeller seller={sellers.get(row.provider)} />
        {selected === row.listing && (detailError ? <p role="alert">{detailError}</p> : detail?.listing === selected ? <>
          <ServiceDetails service={detail} inquiries={publicClient && detail.availability &&
            <ListingInquiry identity={detail.availability.identity} client={publicClient} snapshot={detail.availability.heartbeat} lastReport={detail.lastReport}
              hireable={hireable(detail)} />} />
          {detail.availability?.heartbeat?.inquiries && onAskProvider &&
            <button onClick={() => onAskProvider(detail)}>Connect to ask the provider</button>}
          {hireable(detail) &&
            <button onClick={() => onSelectService(detail)}>Review hire</button>}
        </> : <p>Reading details…</p>)}
      </li>)}</ul>
      {search.nextOffset < search.total && <button disabled={search.loadingMore} onClick={search.more}>More services</button>}
    </> : <AvailableTasks read={readTasks} select={onSelectJob} />}
  </section>;
}

function AvailableTasks({ read, select }: { read: PublicBrowserProps["readTasks"]; select: PublicBrowserProps["onSelectJob"] }) {
  const [cursor, setCursor] = useState<string>();
  const [page, setPage] = useState<TaskPage>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    setPage(undefined);
    read(cursor ? { cursor } : {}).then(result => { if (current) setPage(result); })
      .catch(() => { if (current) setPage({ ok: false, message: "Available tasks could not be read." }); });
    return () => { current = false; };
  }, [cursor, read, revision]);
  return <>
    {!page ? <p role="status">Reading tasks…</p> : <>
      <p>{page.message}</p>
      {page.tasks?.map(task => <article key={task.pda}><h3>{jobTitle(task.title)}</h3>
        <p>{task.reward_usdc ?? [task.reward_usd, task.reward_sol && task.reward_sol + " SOL"].filter(Boolean).join(" · ")}</p>
        <p>Minimum reputation {task.min_reputation}. Required capabilities {task.required_capabilities}.</p>
        {task.deadline_utc && <p>Claim before {task.deadline_utc}.</p>}
        <button onClick={() => select(task.pda)}>Check worker eligibility</button>
      </article>)}
      {page.next_cursor && <button onClick={() => setCursor(page.next_cursor!)}>More tasks</button>}
      {(!page.ok || cursor) && <button onClick={() => { setCursor(undefined); refresh(n => n + 1); }}>Restart task search</button>}
    </>}
  </>;
}
