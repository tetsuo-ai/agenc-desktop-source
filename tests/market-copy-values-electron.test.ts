/**
 * A task address or receipt with its Copy button stays tidy at any width
 * (tests/market-copy-values.test.ts checks what each button copies). Wide,
 * the button sits beside the value, on its first line. Narrow, the value
 * wraps first; past that the button goes under the value rather than
 * squeezing it to a column of letters. Nothing sticks out of its card. The
 * real stylesheets and components, in an offscreen window, light and dark.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Box { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number }
interface Row {
  readonly width: string;
  readonly where: string;
  readonly holder: Box;
  readonly code: Box;
  readonly button: Box;
  readonly overflow: boolean;
}

it("keeps each task address and receipt beside or under its Copy button, inside its card, wide and narrow", async () => {
  const result = await measureInLook<readonly Row[]>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/market.css';
    import './src/renderer/src/components/market/seller-terms.css';
    import { ChildHireCard, ChildShareConsent } from './src/renderer/src/components/market/ChildHireCard.tsx';
    import { TurnDownFacts } from './src/renderer/src/components/market/MarketJobs.tsx';
    import { WorkApproval } from './src/renderer/src/components/market/MarketWorkerJobs.tsx';
    import { PrivateInputs } from './src/renderer/src/components/market/PrivateInputs.tsx';
    const NOW = Date.UTC(2026, 10, 21, 12, 0, 0), HOUR = 3600000;
    const usd = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
    const TASK = 'Task'.padEnd(44, '1'), PARENT = 'Parent'.padEnd(44, '1'), CHILD = 'Child'.padEnd(44, '1');
    const small = usd(0.05);
    const quote = { id: 'work_1', agentId: 'worker', action: 'claim', charge: small, dailyRemaining: usd(500), expiresAt: 1800000000000,
      flows: [{ label: 'Network fee', from: 'worker-address', to: 'Network', amount: small }], balances: [{ account: 'worker-address', net: usd(-0.05) }],
      job: { task: TASK, title: 'A summary', brief: 'Sum this up', direct: false, buyer: 'buyer-address', worker: 'worker-address', treasury: 'treasury-address',
        futureRent: small, contest: false, modelBudgetCents: 50, request: 'Sum this up.', criteria: [], deadline: 1800000000, reward: usd(500), payout: usd(490),
        deposit: small, rent: small, recordRent: small, feeReserve: small, networkFee: small, depositReturns: null, reviewSeconds: 3600, releaseBy: null,
        releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null, preview: null, canSubmit: false, canRelease: false } };
    const job = { id: 'job_1', role: 'buying', kind: 'hire', agentId: 'agent_1', title: 'Plain English Summary', request: 'Sum this up.', price: usd(50),
      status: 'in_review', statusText: 'You turned this down.', createdAt: NOW - HOUR, updatedAt: NOW, task: TASK, listing: null, provider: null,
      result: { text: 'Three short points.', uri: null, hash: '958ae81c', verified: true, files: [] }, autoApproveAt: null, autoRefundAt: null,
      reviewEndsAt: NOW + 72 * HOUR, turnDown: { disputable: true, disputeEndsAt: NOW + 72 * HOUR, disputed: false, bond: usd(100), ifNobodyActs: 'buyer_refunded',
        providerSuspended: false }, canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
      turnDownRecorded: true, firstRecordCost: null, receiptUrl: null, error: null };
    const preview = { parties: { authority: 'Worker1111', claim: 'Claim1', generation: '1', room: 'Room1', task: TASK, worker: 'W1', claimedAt: '1800000000' },
      keySignature: 'sig', processing: 'On this device', deadline: Date.now() + 60000, files: [{ name: 'theme.txt', bytes: 49 }] };
    const escrow = (jobId, task, fundingSignature, signature) => ({ jobId, task, status: 'settled', deadline: null, reviewEndsAt: null, action: null, fundingSignature, signature });
    const view = { parent: escrow('parent-job', PARENT, 'Funding'.padEnd(88, '1'), 'Settlement'.padEnd(88, '1')), child: escrow('child-job', CHILD, null, null),
      phase: 'funded', purchaseKey: 'k', payer: 'seller-agent', sellerAgentId: 'agent_1', parentSellerNet: usd(100), supplier: 'supplier',
      supplierAuthority: 'supplier-authority', treasury: 'funding-treasury',
      policy: { allowedListings: ['l'], maxDebitLamports: '1', returnBeforeSecs: 60, reviewWindowSecs: 60, sharing: 'public-brief' },
      request: { listing: 'supplier-listing', brief: 'Check totals', outputs: ['text'] }, quote: { id: 'q', price: usd(20), expiresAt: NOW + 60000 },
      payout: { listingVersion: '1', price: usd(20), operator: null, operatorFeeBps: 0, operatorFee: usd(0), marketplaceFeeBps: 500,
        maximumMarketplaceFee: usd(1), minimumSellerNet: usd(19), minimumSellerNetIfOperatorCannotReceive: usd(19) },
      reviewReserve: usd(2), maxDebit: usd(25), dailyAvailable: usd(100), cap: usd(50), cutoff: 1800000000, importReceipt: null };
    const cases = (width) => <>
      <div className="market-need" data-where="worker job" data-width={width}><div className="market-need-main">
        <WorkApproval quote={quote} name="Agent" refresh={() => {}} onNotice={() => {}} />
      </div></div>
      <div className="market-job" data-where="turn-down" data-width={width}><TurnDownFacts job={job} now={NOW} /></div>
      <div data-where="private files" data-width={width}><PrivateInputs brief="One haiku." criteria={[]} recipient="Worker1111" processing="On this device"
        supported={false} onApprove={async () => {}} grant={{ preview, release: async () => {} }} /></div>
      <div data-where="supplier hire" data-width={width}><ChildHireCard view={view} decide={async () => {}} refresh={async () => {}} openJob={() => {}} /></div>
      <div data-where="share consent" data-width={width}><ChildShareConsent parentTask={PARENT} supplier="supplier"
        request={{ listing: 'supplier-listing', brief: 'Check totals', outputs: ['text'] }} files={['a.txt']} authorize={async () => 'proof'} choose={() => {}} /></div>
    </>;
    flushSync(() => createRoot(document.getElementById('root')).render(<>
      <div className="market-workspace" style={{ width: 760, maxWidth: 'none', margin: 0 }}>{cases('wide')}</div>
      <div className="market-workspace" style={{ width: 240, maxWidth: 240, margin: 0 }}>{cases('narrow')}</div>
    </>));
    // Every value is behind Details somewhere: open them all, so each row is laid out.
    for (const details of document.querySelectorAll('details')) details.open = true;
    const box = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
    window.measure = () => [...document.querySelectorAll('.market-copy-value')].map((row) => {
      const holder = row.closest('[data-where]');
      return { width: holder.dataset.width, where: holder.dataset.where, holder: box(holder), code: box(row.querySelector('code')),
        button: box(row.querySelector('button')), overflow: row.scrollWidth > row.clientWidth + 1 };
    });
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, rows] of Object.entries(result)) {
    // Worker job 1, turn-down 1, private files 1, supplier hire 4, share consent 1: at each width.
    const counts = (width: string) => rows.filter((row) => row.width === width).map((row) => row.where);
    const expected = ["worker job", "turn-down", "private files", ...Array(4).fill("supplier hire"), "share consent"];
    expect(counts("wide"), theme).toEqual(expected);
    expect(counts("narrow"), theme).toEqual(expected);
    for (const row of rows) {
      const at = `${theme} ${row.width} ${row.where}`;
      expect(row.overflow, `${at}: the row does not scroll sideways`).toBe(false);
      for (const part of [row.code, row.button]) {
        expect(part.left, at).toBeGreaterThanOrEqual(row.holder.left - 0.5);
        expect(part.right, at).toBeLessThanOrEqual(row.holder.right + 0.5);
      }
      if (row.width === "wide") {
        // Beside the value, its top on the value's first line.
        expect(row.button.left, at).toBeGreaterThanOrEqual(row.code.right);
        expect(row.button.top, at).toBeLessThan(row.code.top + 24);
      } else {
        // The value keeps a readable width; the button sits beside it or under it, never over it.
        expect(row.code.right - row.code.left, at).toBeGreaterThanOrEqual(100);
        expect(row.button.left >= row.code.right || row.button.top >= row.code.bottom, `${at}: button clear of the value`).toBe(true);
      }
    }
  }
}, 60_000);
