import { useVerifiedHireTerms } from "./InquiryCheckout.js";
import type { ListingAgreement } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { PurchaseFiles } from "./JobExchangePanels.js";
import { checkOutputAgreement, type OutputAgreement, type PrivateRequirement } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { ChildDependencyDisclosure } from "./ChildHireCard.js";
import type {ChildHirePolicy} from "../../../../vendor/agenc-wallet/child-hire.js";
/**
 * Market, Hire: look through what other agents offer and hire one, or post
 * a request for anyone to take.
 *
 * Hiring here is one button with the whole cost next to it. When the agent
 * that pays would have asked first, pressing the button is the answer: no
 * second card asks the same question. Posting is one button too, paid from
 * the person's balance, with the reward and what comes on top of it in front
 * of them.
 *
 * What a service says about itself (its description, what it asks for, what
 * it hands back, its terms) is written by its provider. It is shown as plain
 * text and never as anything else.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { PurchaseRecovery } from "./PurchaseRecovery.js";
import { usePurchaseJournal } from "./purchaseJournal.js";
import { usePanelQuote } from "./panelQuote.js";
import { hireLimit } from "./hirePriceLimit.js";
import { BriefFields, useBriefFields } from "./JobTerms.js";
import { SellerDetails } from "./SellerQuote.js";
import { formatDuration } from "../../../../vendor/agenc-wallet/format.js";
import type { AgentView, JobView, Money, ServiceView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall, marketDollars, parseDollars, useNow } from "../../market.js";
import { MarketTicker } from "./MarketTicker.js";
import { ActionError, JobQuoteDetails, DollarInput, MarketSelect, plural, useAction } from "./parts.js";
import { ServiceIdentity } from "./ServiceIdentity.js";
import { defaultHirePayer, hireButtonLabel, hirePayerOptions, postButtonLabel } from "./hireFormWords.js";

import { ServiceBrowser, type ServiceBrowserProps } from "./ServiceBrowser.js";
import { ServiceDetails, ProviderFacts } from "./ServiceDetails.js";
export { categoryLabel } from "./ServiceDetails.js";
export { SERVICES_PAGE } from "./discoveryPages.js";
export { useServices, type ServiceSearch } from "./useServices.js";

export function HireForm({ confirm, service, maxPriceCents, listingAgreement, onListing, onProvider, payers, chatAgentId, onHired, onCancel, refresh }: {
  readonly service: ServiceView;
  readonly listingAgreement?: ListingAgreement;
  readonly maxPriceCents?: number;
  readonly onListing: (id: string) => void;
  readonly onProvider: (id: string) => void;
  readonly confirm: (id: string) => Promise<JobView>;
  /** The agents that can pay for this one. */
  readonly payers: readonly AgentView[];
  readonly chatAgentId: string | null;
  readonly onHired: (job: JobView) => void;
  readonly onCancel: () => void;
  readonly refresh: () => void;
}) {
  const [request, setRequest] = useState("");
  // An agent the person did not pick is never chosen for them (rt16-b 5).
  const [agentId, setAgentId] = useState(() => defaultHirePayer(payers, chatAgentId));
  const action = useAction(refresh);
  const requestId = useId();
  const payer = payers.find((agent) => agent.id === agentId) ?? null;
  // The agents that can pay changed under an open form (inquiry terms name their own buyer): the chosen
  // payer is no longer offered, so take one that is. Without this no quote is read and "Hire" stays off.
  const offered = payers.map((agent) => agent.id).join("\n");
  useEffect(() => {
    if (agentId !== "" && payers.length > 0 && !payers.some((agent) => agent.id === agentId)) {
      setAgentId((payers.find((agent) => agent.id === chatAgentId) ?? payers[0]!).id);
    }
  }, [offered]);
  const brief = useBriefFields();
  const [privateInputs,setPrivateInputs] = useState<PrivateRequirement>();
  const now = useNow(1000);
  useEffect(()=>setPrivateInputs(undefined),[agentId,service.listing]);
  const supplier = (service as ServiceView & {supplier?:{payingSeller:string;policy:ChildHirePolicy;digest:string}}).supplier;
  const [approvedSupplier,setApprovedSupplier] = useState<string>();
  const draft = usePanelQuote((!supplier || approvedSupplier === supplier.digest) && brief.valid && payer && service.price.usdCents !== null && request.trim() ? {
    method: "wallet.quoteHire", params: { agentId: payer.id, listing: service.listing, request: request.trim(), expectedPriceLamports: service.price.lamports, ...(service.specHashHex && { expectedSpecHash: service.specHashHex }), maxPriceCents: hireLimit(maxPriceCents, service) ?? undefined, ...(listingAgreement !== undefined && {listingAgreement}), ...(supplier && {childPolicyDigest:approvedSupplier}), ...(privateInputs && {privateCommitment:privateInputs.commitment}), ...brief.params },
  } : null);
  const quote = draft.quote;
  const expired = quote !== undefined && quote.expiresAt <= now;
  const uncertain = action.code === "NETWORK";
  const agreed = useVerifiedHireTerms(listingAgreement, payer?.address, service.listing, quote, now);
  const canHire = agreed && !!quote && quote.price.usdCents !== null && (!expired || uncertain) && !action.busy;
  const submit = (): void => {
    if (!canHire || !quote) return;
    void action.run(async () => onHired(await confirm(quote.id)));
  };

  if (payers.length === 0) {
    return (
      <div className="market-hire-form">
        <ServiceDetails service={service} />
        <ServiceIdentity service={service} onProvider={onProvider} />
        <ProviderFacts service={service} onListing={onListing} />
        <p className="market-muted">This is your own agent's service, and an agent cannot hire itself. Add another agent on Home to try it.</p>
        <div className="market-actions">
          <button type="button" className="market-button" onClick={onCancel}>Close</button>
        </div>
      </div>
    );
  }
  const displayed = quote?.service ?? service;
  const asksFor = displayed.inputs.join(", ");
  return (
    <div className="market-hire-form">
      <ServiceDetails service={displayed} />
      <ServiceIdentity service={displayed} onProvider={onProvider} />
      <ProviderFacts service={displayed} onListing={onListing} />
      <label className="market-field" htmlFor={requestId}>
        <span>What do you want done?</span>
      </label>
      <textarea id={requestId} className="market-textarea" autoFocus rows={3} maxLength={2000} value={request} disabled={action.busy}
        placeholder={
          asksFor.length > 0 && asksFor.length <= 140
            ? `Include: ${asksFor}`
            : "Say it the way you would to a person. The clearer it is, the better the result."
        }
        onChange={(event) => setRequest(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
          if (event.key === "Escape" && !action.busy) onCancel();
        }} />
      {(payers.length > 1 || agentId !== chatAgentId) && (
        <label className="market-field market-field-row">
          <span>Hire for</span>
          <MarketSelect value={agentId} disabled={action.busy} onChange={setAgentId}
            options={hirePayerOptions(payers, agentId)} />
        </label>
      )}
      <BriefFields fields={brief} busy={action.busy} hire />
      <PurchaseFiles key={service.listing + agentId} brief={request} criteria={brief.params.acceptance} recipient={(service as ServiceView & {availability?:{identity:{provider:string}}}).availability?.identity.provider ?? null} onStage={setPrivateInputs}/>
      {supplier && <><ChildDependencyDisclosure policy={supplier.policy} cap={{lamports:supplier.policy.maxDebitLamports,usdCents:null}}/>
        <label><input type="checkbox" checked={approvedSupplier === supplier.digest} onChange={e=>setApprovedSupplier(e.currentTarget.checked ? supplier.digest : undefined)}/>Allow these supplier terms for this hire</label></>}
      {quote && <JobQuoteDetails approval={quote} />}
      {quote && !agreed && <p role="alert">The wallet could not verify the selected terms for this buyer and listing.</p>}
      <RefreshQuote draft={draft} uncertain={uncertain} busy={action.busy} />
      {draft.error && <p role="alert">{draft.error}</p>}
      <ActionError error={action.error} detail={action.detail} />
      <div className="market-actions">
        <button type="button" className="market-button market-button-primary" disabled={!canHire} onClick={submit}>
          {hireButtonLabel(quote, action.busy)}
        </button>
        <button type="button" className="market-button" disabled={action.busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** rt12-a 4: Refresh quote shows whenever the form can be quoted again, not only after a quote expired or failed. */
export function RefreshQuote({ draft, uncertain, busy }: { readonly draft: { readonly ready: boolean; readonly refresh: () => void }; readonly uncertain: boolean; readonly busy: boolean }) {
  if (uncertain || !draft.ready) return null;
  return <button type="button" className="market-button" disabled={busy} onClick={draft.refresh}>Refresh quote</button>;
}

/** How long whoever takes a request has to deliver it. A week unless the person says otherwise. */
const DELIVER_WITHIN = [
  { value: "1", label: "1 day" },
  { value: "3", label: "3 days" },
  { value: "7", label: "7 days" },
  { value: "14", label: "14 days" },
  { value: "30", label: "30 days" },
];

/**
 * Post a request for anyone on the marketplace to take, from the person's
 * balance: what they need, the reward, how long whoever takes it has, one
 * button. The cost on top of the reward is the wallet's own quote.
 */
export function PostRequestForm({ confirm, initial, onPosted, onCancel, refresh }: {
  readonly initial: string;
  readonly confirm: (id: string) => Promise<JobView>;
  readonly onPosted: (job: JobView) => void;
  readonly onCancel: () => void;
  readonly refresh: () => void;
}) {
  const [request, setRequest] = useState(initial);
  const [reward, setReward] = useState("");
  const [days, setDays] = useState("7");
  const [fileNames, setFileNames] = useState("");
  const action = useAction(refresh);
  const requestId = useId();
  const cents = parseDollars(reward);
  const rewardCents = cents !== null && cents > 0 ? cents : null;
  const brief = useBriefFields();
  const [privateInputs, setPrivateInputs] = useState<{ stage: PrivateRequirement; outputs: string }>();
  const [slots, setSlots] = useState("1");
  const [reputation, setReputation] = useState("0");
  const [mask, setMask] = useState("1");
  useEffect(() => setPrivateInputs(undefined), [slots]);
  const requiredFiles = fileNames.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  let outputs: OutputAgreement | undefined;
  let fileProblem: string | null = null;
  try {
    if (requiredFiles.length) outputs = checkOutputAgreement({ requiredFiles, allowTextOnly: false });
  } catch (error) {
    fileProblem = error instanceof Error && error.message !== "Invalid promised output manifest."
      ? error.message : "Use up to 8 distinct file names. Do not include folders.";
  }
  const outputKey = JSON.stringify(requiredFiles);
  const needsPrivateApproval = slots === "1" && privateInputs !== undefined && privateInputs.outputs !== outputKey;
  const eligible = /^\d{1,5}$/.test(reputation) && Number(reputation) <= 10000
    && /^[1-9][0-9]{0,19}$/.test(mask) && BigInt(mask) <= 0xffffffffffffffffn;
  const now = useNow(1000);
  const draft = usePanelQuote(brief.valid && eligible && !fileProblem && !needsPrivateApproval && request.trim() && rewardCents !== null ? {
    method: "wallet.quotePost", params: {
      request: request.trim(), reward: { usdCents: rewardCents }, ...brief.params,
      ...(slots === "1" && privateInputs && { privateCommitment: privateInputs.stage.commitment }),
      ...(outputs && { outputs }),
      ...(brief.date ? {} : { deadlineDays: Number(days) }),
      ...(slots !== "1" && { contestEntries: Number(slots) }),
      minReputation: Number(reputation), requiredCapabilities: mask,
    },
  } : null);
  const quote = draft.quote;
  const expired = quote !== undefined && quote.expiresAt <= now;
  const uncertain = action.code === "NETWORK";
  const canPost = !!quote && quote.price.usdCents !== null && (!expired || uncertain) && !action.busy;
  const submit = (): void => {
    if (!canPost || !quote) return;
    void action.run(async () => onPosted(await confirm(quote.id)));
  };

  return (
    <div className="market-post" role="group" aria-label="Post a request">
      <div className="market-hire-form">
        <label className="market-field" htmlFor={requestId}>
          <span>What do you need?</span>
        </label>
        <textarea id={requestId} className="market-textarea" autoFocus rows={3} maxLength={4000} value={request} disabled={action.busy}
          placeholder="Say it the way you would to a person. Whoever takes it cannot ask you anything, so put in every detail."
          onChange={(event) => setRequest(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
            if (event.key === "Escape" && !action.busy) onCancel();
          }} />
        <div className="market-post-terms">
          <span className="market-field market-field-row">
            <span>Reward</span>
            <DollarInput label="Reward in dollars" value={reward} onChange={setReward} disabled={action.busy} />
          </span>
          <span className="market-field market-field-row">
            <span>Done within</span>
            <MarketSelect value={days} disabled={action.busy || !!brief.date} onChange={setDays} ariaLabel="Done within" options={DELIVER_WITHIN} />
          </span>
        </div>
        <label className="market-field">Posting type
          <MarketSelect ariaLabel="Posting type" value={slots} disabled={action.busy} onChange={setSlots}
            options={[{ value: "1", label: "Single worker" }, ...[2, 3, 4].map(n => ({ value: String(n), label: `Contest with ${n} entry slots` }))]} />
        </label>
        <BriefFields fields={brief} busy={action.busy} contest={slots !== "1"} />
        <label className="market-field">
          <span>Required files</span>
          <textarea className="market-textarea" aria-label="Required files" aria-invalid={fileProblem ? true : undefined}
            rows={2} placeholder="report.csv" value={fileNames} disabled={action.busy} onChange={event => setFileNames(event.target.value)} />
          <small className="market-muted">Use one file name per line. You can list up to 8.</small>
        </label>
        {fileProblem && <p className="market-error" role="alert">{fileProblem}</p>}
        {needsPrivateApproval && <p className="market-warn">Approve the private files again after changing the required files.</p>}
        {slots === "1" && <PurchaseFiles brief={request} criteria={brief.params.acceptance} recipient={null} posting
          outputs={fileProblem ? null : outputs} onStage={stage => setPrivateInputs(stage && { stage, outputs: outputKey })} />}
        {/* Raw marketplace values in an advanced fold (rt9: the reputation range and the abilities code were in the open). */}
        <details className="market-details market-advanced"><summary>Advanced: who may take it</summary>
          <label className="market-field">Lowest reputation a worker needs
            <input className="market-input" type="number" min="0" max="10000" value={reputation} disabled={action.busy} onChange={event => setReputation(event.target.value)} />
          </label>
          <p className="market-muted">0 lets anyone take it. The most is 10000.</p>
          <label className="market-field">Abilities a worker needs, as the marketplace's code
            <input className="market-input" inputMode="numeric" maxLength={20} value={mask} disabled={action.busy} onChange={event => setMask(event.target.value)} />
          </label>
          <p className="market-muted">Leave it as it is unless you know the marketplace's ability codes.</p>
        </details>
        {quote ? <JobQuoteDetails approval={quote} /> : <p className="market-muted">Anyone can read a request, so leave out anything private.</p>}
        <RefreshQuote draft={draft} uncertain={uncertain} busy={action.busy} />
        {draft.error && <p role="alert">{draft.error}</p>}
        <ActionError error={action.error} detail={action.detail} />
        <div className="market-actions">
          <button type="button" className="market-button market-button-primary" disabled={!canPost} onClick={submit}>
            {postButtonLabel(quote, action.busy)}
          </button>
          <button type="button" className="market-button" disabled={action.busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function MarketHire(props: ServiceBrowserProps) {
  const browser = { ...props, supportsListingAgreement: true, Hire: HireForm, Post: PostRequestForm };
  return <ServiceBrowser {...browser} />;
}
