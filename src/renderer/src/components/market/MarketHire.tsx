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

import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useKeptFields, type FormSlot } from "./purchaseJournal.js";
import { approvalFromMain, usdcUnits } from "../../../../shared/market.js";
import { usdcText, useFundingScope } from "./reviewMoney.js";
import { usePanelQuote, type QuotePress } from "./panelQuote.js";
import { ReadyToPost, type PostList } from "./ReadyToPost.js";
import { formatUsd, parseUsdc, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { CurrencyChoice, UsdcInput, useNewPrice } from "./CurrencyChoice.js";
import { hasNamedFiles } from "./MissingDeliveryFiles.js";
import { BriefFields, useBriefFields } from "./JobTerms.js";
import { asksAbility, durationWords, reputationWords, requiredAbilityWords, whenWords } from "./plainWords.js";
import type { AgentView, ApprovalView, JobView, ServiceView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { parseDollars, useNow } from "../../market.js";
import { FullField, ActionError, approvalButton, JobQuoteDetails, DollarInput, MarketSelect, add, useAction, useRefusalOf, focusOnLoss } from "./parts.js";
import { ServiceIdentity } from "./ServiceIdentity.js";
import { defaultHirePayer, hireButtonLabel, hirePayerOptions, postButtonLabel } from "./hireFormWords.js";

import { ServiceBrowser, type ServiceBrowserProps } from "./ServiceBrowser.js";
import { ServiceDetails, ProviderFacts } from "./ServiceDetails.js";
import { withRead } from "./discoveryPages.js";
import { DecisionButtons } from "./Terms.js";
export { categoryLabel } from "./ServiceDetails.js";
export { SERVICES_PAGE } from "./discoveryPages.js";
export { useServices, type ServiceSearch } from "./useServices.js";

function usePurchaseFunds(action: ReturnType<typeof useAction>, quote: ApprovalView | undefined, main?: WalletOverview["main"], agent?: AgentView | null) {
  const payer = quote && approvalFromMain(quote) ? main : agent;
  const total = quote && (quote.total ?? (quote.price.mint ? quote.deposits : add(quote.price, quote.deposits)));
  return useFundingScope(action, payer, total, quote?.price);
}

function quoteWait(busy?: boolean, offline?: boolean) {
  return busy ? "The connection is busy. The quote will wait." : offline ? "Market is offline. The quote will wait." : "";
}

interface FormProps {
  readonly offline?: boolean;
  readonly rpcBusy?: boolean;
  readonly main?: WalletOverview["main"];
  readonly form?: FormSlot;
  readonly shown?: boolean;
  readonly paused?: boolean;
  readonly confirm: (id: string, revision: string | undefined, press: QuotePress) => Promise<JobView>;
}

// A saved draft or an edit may arrive after the person went back to search.
function useRequestFocus(heading: { readonly current: HTMLElement | null }) {
  const request = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = request.current;
    const now = document.activeElement;
    if (!field || field.closest("[hidden],[inert]")) return;
    if (!now || now === document.body || !document.contains(now) ||
        (now.matches('button[aria-expanded="true"]') && now.closest(".market-service")?.contains(field))) field.focus();
  }, []);
  return (node: HTMLTextAreaElement | null) => {
    request.current = node;
    return focusOnLoss(heading)(node);
  };
}

export function HireForm({ form, main, shown, paused, offline, rpcBusy, confirm, service, inquiries, report, maxPriceCents, listingAgreement, onListing, onProvider, payers, chatAgentId, onHired, onCancel, refresh }: FormProps & {
  readonly service: ServiceView;
  readonly inquiries?: ReactNode;
  readonly report?: ReactNode;
  readonly listingAgreement?: ListingAgreement;
  readonly maxPriceCents?: number;
  readonly onListing: (id: string) => void;
  readonly onProvider: (id: string) => void;
  /** The agents that can pay for this one. */
  readonly payers: readonly AgentView[];
  readonly chatAgentId: string | null;
  readonly onHired: (job: JobView) => void;
  readonly onCancel: () => void;
  readonly refresh: () => void;
}) {
  const waiting = quoteWait(rpcBusy, offline);
  useEffect(() => {
    if (shown === false || offline || rpcBusy || !window.agenc?.marketCall) return;
    // Older wallets simply decline this optional read.
    void window.agenc.marketCall("wallet.prepareHire", {
      listing: service.listing, version: service.listingVersion, provider: service.provider,
    }).catch(() => {});
  }, [shown, offline, rpcBusy, service.listing, service.listingVersion, service.provider]);
  const saved = form?.saved?.fields;
  const [request, setRequest] = useState(saved?.request ?? "");
  // An agent the person did not pick is never chosen for them (rt16-b 5).
  const [agentId, setAgentId] = useState(() => saved
    ? payers.some(agent => agent.id === saved.agentId) ? saved.agentId! : ""
    : defaultHirePayer(payers, chatAgentId));
  const action = useAction(refresh);
  const requestId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const field = useRequestFocus(heading);
  const payer = payers.find((agent) => agent.id === agentId) ?? null;
  // The agents that can pay changed under an open form (inquiry terms name their own buyer): the chosen
  // payer is no longer offered, so take one that is. Without this no quote is read and "Hire" stays off.
  const offered = payers.map((agent) => agent.id).join("\n");
  useEffect(() => {
    if (agentId !== "" && payers.length > 0 && !payers.some((agent) => agent.id === agentId)) {
      setAgentId((payers.find((agent) => agent.id === chatAgentId) ?? payers[0]!).id);
    }
  }, [offered]);
  const brief = useBriefFields(saved);
  const revision = useKeptFields(form, { request, agentId, criteria: brief.criteria, date: brief.date, ...brief.entry });
  useRefusalOf(action, JSON.stringify([request, brief.criteria]));
  const [privateInputs,setPrivateInputs] = useState<PrivateRequirement>();
  const now = useNow(1000);
  useEffect(()=>setPrivateInputs(undefined),[agentId,service.listing]);
  const supplier = (service as ServiceView & {supplier?:{payingSeller:string;policy:ChildHirePolicy;digest:string}}).supplier;
  const [approvedSupplier,setApprovedSupplier] = useState<string>();
  const uncertain = action.code === "NETWORK";
  const blocked = shown === false || !!waiting || !!paused || action.busy || uncertain;
  // Cancel keeps the draft first. Nobody is being hired then, so the button beside it keeps its words.
  const [leaving, setLeaving] = useState(false);
  const hiring = action.busy && !leaving;
  const cancel = () => {
    if (!form || !revision.current) return onCancel();
    setLeaving(true);
    void action.run(async () => {
      if (await form.save(revision.current)) onCancel();
    }).finally(() => setLeaving(false));
  };
  // Only a limit the person set binds in dollars. Without one the quote holds the listing's own price: a limit made
  // from the shown dollars refused a service at $0.7001 that was listed as $0.70 (mainnet, 2026-12-30).
  const draft = usePanelQuote((!supplier || approvedSupplier === supplier.digest) && brief.valid && payer && (service.price.mint || service.price.usdCents !== null) && request.trim() ? {
    method: "wallet.quoteHire", params: { agentId: payer.id, listing: service.listing, request: request.trim(), expectedPriceLamports: service.price.lamports, ...(service.price.mint && {expectedMint:service.price.mint}), ...(service.specHashHex && { expectedSpecHash: service.specHashHex }), maxPriceCents, ...(listingAgreement !== undefined && {listingAgreement}), ...(supplier && {childPolicyDigest:approvedSupplier}), ...(privateInputs && {privateCommitment:privateInputs.commitment}), ...brief.params },
  } : null, { shown, paused: blocked, rpcBusy: !!waiting });
  const quote = draft.quote;
  const funds = usePurchaseFunds(action, quote, main, payer);
  const expired = quote !== undefined && quote.expiresAt <= now;
  const agreed = useVerifiedHireTerms(listingAgreement, payer?.address, service.listing, quote, now);
  const payment = quote && approvalButton(quote, { form: hireButtonLabel(quote, hiring) });
  const canHire = agreed && !!payment && !expired && !blocked;
  const submit = (): void => {
    const press = draft.press();
    if (!canHire || !press) return;
    void action.run(async () => onHired(await confirm(press.quote.id, revision.current, press)), funds);
  };
  // The price and terms are the quote's. The seller's record and the description stay as they were read: the quote
  // reads the service afresh in the wallet, and its own copy of both is often still loading (0.1.35).
  const offer = quote?.service ?? service;
  const known = useRef(service);
  const displayed = withRead(offer, service, offer, known.current);
  known.current = displayed;

  if (payers.length === 0) {
    return (
      <div className="market-hire-form">
        <ServiceDetails service={service} inquiries={inquiries} />
        <ServiceIdentity service={service} onProvider={onProvider} />
        <ProviderFacts service={service} onListing={onListing} />
        <p className="market-muted">This is your own agent's service, and an agent cannot hire itself. Add another agent on Home to try it.</p>
        <div className="market-actions">
          <button type="button" className="market-button" onClick={onCancel}>Close</button>
        </div>
      </div>
    );
  }
  const asksFor = displayed.inputs.join(", ");
  return (
    <div className="market-hire-form" ref={heading} tabIndex={-1} role="group" aria-label={`Hire ${displayed.name}`}>
      <ServiceDetails service={displayed} inquiries={inquiries} />
      {service.price.mint && <p>Keep a little SOL for fees and rent when you hire with USDC.</p>}
      <ServiceIdentity service={displayed} onProvider={onProvider} report={report} />
      <ProviderFacts service={displayed} onListing={onListing} />
      <label className="market-field" htmlFor={requestId}>
        <span>What do you want done?</span>
      </label>
      <textarea ref={field} id={requestId} className="market-textarea" rows={3} maxLength={2000} value={request} disabled={action.busy}
        placeholder={
          asksFor.length > 0 && asksFor.length <= 140
            ? `Include: ${asksFor}`
            : "Say it the way you would to a person. The clearer it is, the better the result."
        }
        onChange={(event) => setRequest(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!event.repeat) submit();
          }
          if (event.key === "Escape" && !action.busy) cancel();
        }} />
      <FullField text={request} max={2000} />
      {(payers.length > 1 || agentId !== chatAgentId) && (
        <label className="market-field market-field-row">
          <span>Paid by</span>
          <MarketSelect ariaLabel="Paid by" value={agentId} disabled={action.busy} onChange={setAgentId}
            options={hirePayerOptions(payers, agentId)} />
        </label>
      )}
      <BriefFields fields={brief} busy={action.busy} hire namedFiles={!privateInputs && hasNamedFiles(quote?.acceptance)} />
      <PurchaseFiles key={service.listing + agentId} brief={request} criteria={brief.params.acceptance} recipient={(service as ServiceView & {availability?:{identity:{provider:string}}}).availability?.identity.provider ?? null} onStage={setPrivateInputs}/>
      {supplier && <><ChildDependencyDisclosure policy={supplier.policy} cap={{lamports:supplier.policy.maxDebitLamports,usdCents:null}}/>
        <label><input type="checkbox" checked={approvedSupplier === supplier.digest} onChange={e=>setApprovedSupplier(e.currentTarget.checked ? supplier.digest : undefined)}/>Allow these supplier terms for this hire</label></>}
      {quote && <JobQuoteDetails approval={quote} />}
      {!payer ? <p className="market-muted">Choose an agent to get a quote.</p> :
        !request.trim() && <p className="market-muted">Describe the work to get a quote.</p>}
      {quote && !agreed && <p role="alert">Market could not verify the selected terms for this buyer and listing.</p>}
      <RefreshQuote heading={heading} draft={draft} uncertain={uncertain} busy={blocked} />
      {waiting ? <p className="market-muted" role="status">{waiting}</p> : draft.error && <p role="alert">{draft.error}</p>}
      <ActionError error={action.error} detail={action.detail} />
      <DecisionButtons by="hiring">
        <button ref={focusOnLoss(heading)} type="button" key={quote?.id} className="market-button market-button-primary market-purchase-decision" disabled={!canHire} onClick={submit}
          {...(hiring || !quote ? { children: hireButtonLabel(undefined, hiring) } : payment ?? { children: "Cost unavailable" })} />
        <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy} onClick={cancel}>
          Cancel
        </button>
      </DecisionButtons>
    </div>
  );
}

/** rt12-a 4: Refresh quote shows whenever the form can be quoted again, not only after a quote expired or failed. */
export function RefreshQuote({ heading, draft, uncertain, busy }: { readonly heading?: { readonly current: HTMLElement | null }; readonly draft: { readonly ready: boolean; readonly reading?: boolean; readonly change?: string; readonly refresh: () => void }; readonly uncertain: boolean; readonly busy: boolean }) {
  if (uncertain || !draft.ready) return null;
  const message = draft.reading ? "Getting the current price." : draft.change;
  return <>
    <p className={message ? "market-muted" : "market-sr"} data-market-exact-amount="" role="status">{message}</p>
    {!draft.reading && <button ref={heading && focusOnLoss(heading)} type="button" className="market-button" disabled={busy} onClick={draft.refresh}>Refresh quote</button>}
  </>;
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
export function PostRequestForm({ form, main, shown, paused, offline, rpcBusy, confirm, initial, onPosted, onCancel, refresh, usdcEnabled, list }: FormProps & {
  readonly list?: PostList;
  readonly usdcEnabled?: boolean;
  readonly initial: string;
  readonly onPosted: (job: JobView) => void;
  readonly onCancel: () => void;
  readonly refresh: () => void;
}) {
  const waiting = quoteWait(rpcBusy, offline);
  const saved = form?.saved?.fields;
  const [request, setRequest] = useState(saved?.request ?? initial);
  const [days, setDays] = useState(saved?.days ?? "7");
  const [fileNames, setFileNames] = useState(saved?.fileNames ?? "");
  const action = useAction(refresh);
  const requestId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const field = useRequestFocus(heading);
  // Keep the selector mounted without enabling a new USDC quote from stale data.
  const offeredUsdc = useRef(usdcEnabled);
  useEffect(() => { if (!waiting) offeredUsdc.current = usdcEnabled; }, [waiting, usdcEnabled]);
  const showUsdc = waiting ? offeredUsdc.current : usdcEnabled;
  const price = useNewPrice(showUsdc, "", saved ? { usdc: !!saved.usdc, value: saved.reward ?? "" }
    : initial ? { usdc: !!showUsdc } : undefined);
  const { usdc, value: reward, edit: setReward } = price;
  const cents = usdc ? null : parseDollars(reward);
  const rewardCents = cents !== null && cents > 0 ? cents : null;
  const brief = useBriefFields(saved);
  const [privateInputs, setPrivateInputs] = useState<{ stage: PrivateRequirement; outputs: string }>();
  const [attached, setAttached] = useState(false);
  const unavailableId = useId();
  const hintId = useId();
  const fileErrorId = useId();
  const [slots, setSlots] = useState(saved?.slots ?? "1");
  const [switched, setSwitched] = useState(false);
  const amount = usdc ? (showUsdc && slots === "1" ? parseUsdc(reward) : null) : rewardCents ? {usdCents:rewardCents} : null;
  const balance = usdcUnits(main?.usdcBalance);
  const short = amount && "units" in amount && balance !== null && balance >= 0n ? BigInt(amount.units) - balance : 0n;
  const [reputation, setReputation] = useState(saved?.reputation ?? "0");
  const [mask, setMask] = useState(saved?.mask ?? "1");
  const revision = useKeptFields(price.edited ? form : undefined, {
    request, reward, usdc, days, slots, reputation, mask, fileNames, criteria: brief.criteria, date: brief.date, ...brief.entry,
  });
  useEffect(() => { setPrivateInputs(undefined); setAttached(false); }, [slots]);
  useRefusalOf(action, JSON.stringify([request, brief.criteria, fileNames]));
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
  const validReputation = /^\d{1,5}$/.test(reputation) && Number(reputation) <= 10000;
  const eligible = validReputation && /^[1-9][0-9]{0,19}$/.test(mask) && BigInt(mask) <= 0xffffffffffffffffn;
  const hint = switched && !reward ? "Contests use SOL. Enter a new reward in dollars." :
    !validReputation ? "Check the minimum reputation in Advanced. Use 0 to 10000." :
    !eligible ? "Check the ability code in Advanced. Use 1 for the default." :
    !request.trim() ? "Describe the request to get a quote." :
    !amount && !usdc ? "Enter a positive reward in dollars with up to two decimal places." :
    usdcEnabled && usdc && !reward ? "Enter a reward in USDC." : "";
  const badReward = !usdc && !amount && !!reward;
  const now = useNow(1000);
  const uncertain = action.code === "NETWORK";
  const locked = shown === false || !!paused || action.busy || uncertain;
  const blocked = locked || !!waiting || !!list?.busy;
  const cancel = () => {
    if (list?.busy) return;
    if (!form || !revision.current) return onCancel();
    void action.run(async () => {
      if (await form.save(revision.current)) onCancel();
    });
  };
  const draft = usePanelQuote(brief.valid && eligible && !fileProblem && !needsPrivateApproval && request.trim() && amount ? {
    method: "wallet.quotePost", params: {
      request: request.trim(), reward: amount, ...brief.params,
      ...(slots === "1" && privateInputs && { privateCommitment: privateInputs.stage.commitment }),
      ...(outputs && { outputs }),
      ...(brief.date ? {} : { deadlineDays: Number(days) }),
      ...(slots !== "1" && { contestEntries: Number(slots) }),
      minReputation: Number(reputation), requiredCapabilities: mask,
    },
  } : null, { shown, paused: blocked, rpcBusy: !!waiting });
  const quote = draft.quote;
  const funds = usePurchaseFunds(action, quote, main);
  const expired = quote !== undefined && quote.expiresAt <= now;
  const matchesReward = !!quote && !!amount && ("units" in amount
    ? quote.price.mint === USDC_MINT && quote.price.decimals === 6 && quote.price.lamports === amount.units &&
      (quote.price.units ?? quote.price.lamports) === amount.units
    : quote.price.mint == null && quote.price.usdCents === amount.usdCents);
  const payment = quote && approvalButton(quote, { form: postButtonLabel(quote, action.busy) });
  const canPost = !!payment && matchesReward && !expired && !blocked && !list?.pending;
  const unavailable = slots !== "1" ? "Post contests separately. They cannot go on the list." :
    attached || privateInputs ? "Post requests with attached files separately." : "";
  const canAdd = canPost && !!list?.ready && !unavailable;
  const add = () => {
    const press = draft.press();
    if (canAdd && press) void list?.add(revision.current, press);
  };
  const submit = (): void => {
    const press = draft.press();
    if (!canPost || !press) return;
    void action.run(async () => onPosted(await confirm(press.quote.id, revision.current, press)), funds);
  };

  return (
    <>
    {list && <ReadyToPost formHeading={heading} list={list} disabled={locked} connectionPaused={!!waiting}
      canEdit={!attached && !privateInputs && !request && !(price.edited && reward) && !form?.saved} />}
    <div className="market-post" ref={heading} tabIndex={-1} role="group" aria-label="Post a request">
      <div className="market-hire-form" inert={list?.busy} {...price.track}>
        <label className="market-field" htmlFor={requestId}>
          <span>What do you need?</span>
        </label>
        <textarea ref={field} id={requestId} className="market-textarea" rows={3} maxLength={4000} value={request} disabled={action.busy}
          placeholder="Say it the way you would to a person. Whoever takes it cannot ask you anything, so put in every detail."
          onChange={(event) => setRequest(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!event.repeat) submit();
          }
            if (event.key === "Escape" && !action.busy) cancel();
          }} />
        <FullField text={request} max={4000} />
        <div className="market-post-terms">
          <span className="market-field market-field-row">
            <span>Reward</span>
            <CurrencyChoice enabled={showUsdc} usdc={usdc} disabled={!!waiting || action.busy || slots !== "1"} onChange={price.choose} />
            {usdc ? <UsdcInput label="Reward in USDC" value={reward} onChange={setReward} disabled={action.busy} />
              : <DollarInput label="Reward in dollars" invalid={badReward}
                  describedBy={!amount && eligible && !!request.trim() ? hintId : undefined} value={reward} onChange={setReward} disabled={action.busy} />}
          </span>
          <span className="market-field market-field-row">
            <span>Done within</span>
            <MarketSelect value={days} disabled={action.busy || !!brief.date} onChange={setDays} ariaLabel="Done within" options={DELIVER_WITHIN} />
          </span>
        </div>
        <label className="market-field">Who is paid
          <MarketSelect ariaLabel="Who is paid" value={slots} disabled={action.busy || (!!waiting && usdc)} onChange={next => {
            if (next !== "1" && usdc) price.choose(false);
            setSwitched(next !== "1" && (usdc || switched));
            setSlots(next);
          }}
            options={[{ value: "1", label: "One worker" }, ...[2, 3, 4].map(n => ({ value: String(n), label: `The best of up to ${n} entries (contest)` }))]} />
        </label>
        <BriefFields fields={brief} busy={action.busy} contest={slots !== "1"} namedFiles={!!outputs && !privateInputs} />
        <label className="market-field">
          <span>Required files</span>
          <textarea className="market-textarea" aria-label="Required files" aria-invalid={fileProblem ? true : undefined} aria-describedby={fileProblem ? fileErrorId : undefined}
            rows={2} maxLength={4000} placeholder="report.csv" value={fileNames} disabled={action.busy} onChange={event => setFileNames(event.target.value)} />
          <small className="market-muted">Use one file name per line. You can list up to 8.</small>
        </label>
        {fileProblem && <p id={fileErrorId} className="market-error" role="alert">{fileProblem}</p>}
        {needsPrivateApproval && <p className="market-warn">Approve the private files again after changing the required files.</p>}
        {slots === "1" && <PurchaseFiles brief={request} criteria={brief.params.acceptance} recipient={null} posting
          outputs={fileProblem ? null : outputs} onSelection={setAttached} onStage={stage => setPrivateInputs(stage && { stage, outputs: outputKey })} />}
        {/* Raw marketplace values in an advanced fold (rt9: the reputation range and the abilities code were in the open). */}
        <details className="market-details market-advanced"><summary>Advanced: who may take it</summary>
          <label className="market-field">Lowest reputation a worker needs
            <input className="market-input" type="number" min="0" max="10000" value={reputation} aria-invalid={!validReputation || undefined} aria-describedby={!validReputation ? hintId : undefined} disabled={action.busy} onChange={event => setReputation(event.target.value)} />
          </label>
          <p className="market-muted">0 lets anyone take it. The most is 10000.</p>
          <label className="market-field">Abilities a worker needs, as the marketplace's code
            <input className="market-input" inputMode="numeric" maxLength={20} value={mask} aria-invalid={!eligible && validReputation || undefined} aria-describedby={!eligible && validReputation ? hintId : undefined} disabled={action.busy} onChange={event => setMask(event.target.value)} />
          </label>
          <p className="market-muted">Leave it as it is unless you know the marketplace's ability codes.</p>
        </details>
        <PublicRequestPrivacyPreview brief={request} acceptanceText={brief.criteria} disabled={action.busy}
          files={privateInputs ? undefined : requiredFiles.join("\n")}
          terms={[
            `Reward: ${!amount ? "none yet" : "units" in amount ? usdcText(BigInt(amount.units)) : `${formatUsd(amount.usdCents)} in SOL`}`,
            `Delivery deadline: ${brief.params.deadline ? whenWords(brief.params.deadline * 1000) : `${days} ${days === "1" ? "day" : "days"} after posting`}`,
            `Review after delivery: ${brief.params.reviewWindowSecs > 0 ? durationWords(brief.params.reviewWindowSecs) : "none yet"}`,
            `Who is paid: ${slots === "1" ? "one worker" : `the best of up to ${slots} entries`}`,
            ...(Number(reputation) > 0 ? [`Reputation: ${reputationWords(Number(reputation))}`] : []),
            ...(eligible && asksAbility(mask) ? [`What the worker must be able to do: ${requiredAbilityWords(mask)}`] : []),
            ...(main ? [`Your balance's address: ${main.address}`] : []),
          ].join("\n")} />
        {quote ? <JobQuoteDetails approval={quote} /> : <p className="market-muted">Anyone can read a request, so leave out anything private.</p>}
        <p id={hintId} className={hint ? "market-muted" : "market-sr"} role="status">{hint}</p>
        {!waiting && !draft.error && !action.error && short > 0n && <p className="market-warn">Add {usdcText(short)} to your main balance.</p>}
        {usdc && !waiting && !usdcEnabled && <p role="alert">USDC is unavailable. Switch to SOL and enter a new reward, or reopen this form when USDC is available.</p>}
        {quote && !matchesReward && <p role="alert">The reward does not match your request. Refresh the quote.</p>}
        <RefreshQuote heading={heading} draft={draft} uncertain={uncertain} busy={blocked} />
        {waiting ? <p className="market-muted" role="status">{waiting}</p> : draft.error && <p role="alert">{draft.error}</p>}
        <ActionError error={action.error} detail={action.detail} />
        <DecisionButtons by="posting">
          <button ref={focusOnLoss(heading)} type="button" key={quote?.id} className="market-button market-button-primary market-purchase-decision" disabled={!canPost} onClick={submit}
            {...(action.busy || !quote ? { children: postButtonLabel(undefined, action.busy) } : payment ?? { children: "Cost unavailable" })} />
          <button type="button" ref={focusOnLoss(heading)} className="market-button" key={"add-" + quote?.id} disabled={!canAdd}
            aria-describedby={unavailable ? unavailableId : undefined} onClick={add}>Add to list</button>
          <button type="button" className="market-button" ref={focusOnLoss(heading)} disabled={action.busy} onClick={cancel}>
            Cancel
          </button>
        </DecisionButtons>
        {unavailable && <p className="market-muted" id={unavailableId}>{unavailable}</p>}
      </div>
    </div>
    </>
  );
}

/** Check only the public fields, and only while the person has the preview open. */
export const PublicRequestPrivacyPreview = memo(function PublicRequestPrivacyPreview({ disabled, ...post }: PublicPost & {
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <div>
    <button type="button" className="market-button" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      {open ? "Return to edit" : "Preview public request"}
    </button>
    {open && <PublicText {...post} />}
  </div>;
});

interface PublicPost {
  brief: string;
  acceptanceText: string;
  /** The names of the required files, one per line. Left out when they stay private. */
  files?: string;
  /** What the marketplace records with the request, one line each. */
  terms?: string;
}

// Start only at the beginning of a possible address, even for long unbroken text.
const PRIVACY_PATTERN = /(?<![\w.%+-])([\w.%+-]+@[\w.-]+\.[a-z]{2,})|(?<![\w./])(?:\/Users\/|\/home\/|~\/)[^\s"'<>)\],;]+/gi;

function PublicText({ brief, acceptanceText, files, terms }: PublicPost) {
  let count = 0;
  function highlight(text: string) {
    const parts: ReactNode[] = [];
    let start = 0;
    for (const match of text.matchAll(PRIVACY_PATTERN)) {
      const kind = match[1] ? "email" : "home-path";
      parts.push(text.slice(start, match.index), <mark key={match.index} data-privacy-kind={kind}
        title={match[1] ? "Possible email address" : "Possible home folder path"}>{match[0]}</mark>);
      start = match.index + match[0].length;
      count++;
    }
    return [...parts, text.slice(start)];
  }
  const request = highlight(brief.trim());
  const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean).map(highlight);
  const list = (rows: ReactNode[][]) => <ul>{rows.map((row, i) => <li key={i}>{row}</li>)}</ul>;
  const checks = lines(acceptanceText);
  const names = files === undefined ? undefined : lines(files);
  return <section className="market-privacy-preview" aria-label="Public request preview">
    <p className="market-muted">This preview stays on this device. It leaves out private files.</p>
    <p className={count ? "market-warn" : "market-muted"} role="status">
      {count ? `Check ${count === 1 ? "the highlighted item" : "the " + count + " highlighted items"} before posting.`
        : "No likely email addresses or home folder paths found."}
    </p>
    <strong>Public brief</strong>
    <p>{brief.trim() ? request : "No brief yet."}</p>
    <strong>Acceptance checks</strong>
    {checks.length ? list(checks) : <p>No checks yet.</p>}
    {names && <><strong>Required files</strong>{names.length ? list(names) : <p>None.</p>}</>}
    {terms && <><strong>Reward and terms</strong>{list(lines(terms))}</>}
  </section>;
}

export function MarketHire(props: ServiceBrowserProps) {
  // Attaching the wallet keeps the search field. Leaving or replacing it unmounts
  // the forms and pending checks for that address. Their saved data stays put.
  const [session, setSession] = useState({ scope: props.walletScope, key: 0 });
  if (session.scope !== props.walletScope) {
    setSession({ scope: props.walletScope, key: session.scope === null ? session.key : session.key + 1 });
  }
  return <ServiceBrowser key={session.key} {...props} supportsListingAgreement Hire={HireForm} Post={PostRequestForm} />;
}
