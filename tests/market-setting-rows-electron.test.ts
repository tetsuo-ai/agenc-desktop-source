/**
 * Market setting rows (product decision, 2026-12-03): a setting's controls centre on its title's first line whatever their
 * height, because their first line is one Market control tall. In an agent's "What it may use on a job", the first
 * line may be a lone 18px switch (Search the web as the only extra, or Make pictures while it is off) or a switch
 * with a 28px dropdown, which Market's own width query (520px) puts under the switch when Market is narrow: the
 * switch's line stays one control tall then too. Wrapped under the text, that line starts 8px under it. Supplier
 * settings stack their controls one under another, while a supplier hire's approval, which shares the editor's
 * look, keeps Decline and Approve on one line. The real stylesheets and components, in an offscreen window, light
 * and dark.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Line { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number }
interface Extras {
  readonly agent: string;
  readonly width: string;
  readonly market: number;
  readonly title: Line;
  readonly text: Line;
  readonly first: Line;
  readonly toggle: Line;
  readonly select: Line | null;
}
interface Page {
  readonly extras: readonly Extras[];
  readonly settings: { readonly display: string; readonly section: Line; readonly parts: readonly Line[] };
  readonly approval: { readonly display: string; readonly decline: Line; readonly approve: Line };
}

const middle = (b: { readonly top: number; readonly bottom: number }) => (b.top + b.bottom) / 2;

it("centres a Market setting's first line of controls on its title, also when its dropdown wraps, and keeps a supplier hire's answers on one line", async () => {
  const result = await measureInLook<Page>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import './src/renderer/market.css';
    import './src/renderer/src/components/market/seller-terms.css';
    import { JobExtras } from './src/renderer/src/components/market/MarketHome.tsx';
    import { ChildHireCard, ChildHireSettings } from './src/renderer/src/components/market/ChildHireCard.tsx';
    // Search the web as the only extra; Make pictures off; Make pictures on with its dropdown.
    const doors = {
      search: { available: true, maxPictures: 0, doors: { pictures: 0, search: false } },
      'pictures-off': { available: true, maxPictures: 3, doors: { pictures: 0, search: false } },
      'pictures-on': { available: true, maxPictures: 3, doors: { pictures: 2, search: true } },
    };
    window.agenc.marketJobDoors = (agentId) => Promise.resolve(doors[agentId]);
    const money = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
    const escrow = (jobId, task) => ({ jobId, task, status: 'working', deadline: null, reviewEndsAt: null, action: null, signature: null });
    const view = {
      parent: escrow('parent-job', 'parent-task'), child: escrow('child-job', null), phase: 'approval', purchaseKey: 'k', payer: 'seller-agent',
      sellerAgentId: 'agent_1', parentSellerNet: money(100), supplier: 'supplier', supplierAuthority: 'supplier-authority', treasury: 'funding-treasury',
      policy: { allowedListings: ['l'], maxDebitLamports: '1', returnBeforeSecs: 60, reviewWindowSecs: 3600, sharing: 'public-brief' },
      request: { listing: 'supplier-listing', brief: 'Check the totals', outputs: ['text'] },
      quote: { id: 'q', price: money(20), expiresAt: Date.now() + 60000 },
      payout: { listingVersion: '1', price: money(20), operator: null, operatorFeeBps: 0, operatorFee: money(0), marketplaceFeeBps: 500,
        maximumMarketplaceFee: money(1), minimumSellerNet: money(19), minimumSellerNetIfOperatorCannotReceive: money(19) },
      reviewReserve: money(2), maxDebit: money(25), dailyAvailable: money(100), cap: money(50), cutoff: 1800000000, importReceipt: null,
    };
    const extras = (width) => Object.keys(doors).map((agent) => <div key={agent} data-agent={agent} data-width={width}><JobExtras agentId={agent} disabled={false} /></div>);
    createRoot(document.getElementById('root')).render(<>
      {/* Each its own Market (its own width query): wide enough for the extras beside the text and the dropdown beside
          its switch; then 380px, its content under 520px, so the extras go under the text and the dropdown under the switch. */}
      <div className="market-workspace" style={{ width: 1164, maxWidth: 'none', margin: 0 }}>{extras('wide')}</div>
      <div className="market-workspace" style={{ width: 380, maxWidth: 380, margin: 0 }}>{extras('narrow')}</div>
      <div className="market-workspace" style={{ width: 624, maxWidth: 624, margin: 0 }}>
        <div data-case="settings"><div className="market-setting"><ChildHireSettings seller="agent_1" initial={null} onSave={async () => {}} /></div></div>
        <div data-case="approval"><ChildHireCard view={view} decide={async () => {}} refresh={async () => {}} openJob={() => {}} /></div>
      </div>
    </>);
    const box = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
    // The title's first line box: the text block's top, one line-height tall.
    const titleLine = (text) => {
      const b = text.getBoundingClientRect(); const cs = getComputedStyle(text);
      const top = b.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
      return { top, bottom: top + parseFloat(cs.lineHeight), left: b.left, right: b.right };
    };
    window.measure = async () => {
      // The extras come from Market (a promise): wait until all six are there.
      for (let frame = 0; frame < 600 && document.querySelectorAll('.market-extras').length < 6; frame++) await new Promise((done) => requestAnimationFrame(done));
      const extras = [...document.querySelectorAll('[data-agent]')].map((holder) => {
        const workspace = holder.closest('.market-workspace');
        const setting = holder.querySelector('.market-setting');
        const text = setting.querySelector(':scope > div:first-child');
        const first = setting.querySelector('.market-extras > :first-child');
        const select = first.querySelector('.select-trigger');
        const cs = getComputedStyle(workspace);
        return { agent: holder.dataset.agent, width: holder.dataset.width,
          market: workspace.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
          title: titleLine(text), text: box(text), first: box(first), toggle: box(first.querySelector('.market-toggle')), select: select ? box(select) : null };
      });
      const settings = document.querySelector('[data-case="settings"] section');
      const approval = document.querySelector('[data-case="approval"] section[aria-label="Supplier hire"]');
      const button = (name) => box([...approval.querySelectorAll(':scope > button')].find((b) => b.textContent.trim() === name));
      return { extras,
        settings: { display: getComputedStyle(settings).display, section: box(settings), parts: [...settings.children].map(box) },
        approval: { display: getComputedStyle(approval).display, decline: button('Decline'), approve: button('Approve supplier hire') } };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, m] of Object.entries(result)) {
    expect(m.extras.map((e) => `${e.width} ${e.agent}`), theme).toEqual(["wide search", "wide pictures-off", "wide pictures-on", "narrow search", "narrow pictures-off", "narrow pictures-on"]);
    for (const e of m.extras) {
      const at = `${theme} ${e.width} ${e.agent}`;
      // The narrow Market is under its 520px query; the wide one is not.
      if (e.width === "narrow") expect(e.market, at).toBeLessThanOrEqual(520);
      else expect(e.market, at).toBeGreaterThan(520);
      // The switch sits in the middle of a line one Market control tall at the top of the extras.
      expect(middle(e.toggle) - e.first.top, `${at}: switch in its line`).toBeCloseTo(14, 1);
      expect(e.select !== null, at).toBe(e.agent === "pictures-on");
      if (e.select && e.width === "narrow") {
        // The dropdown wrapped under its switch: the switch's own line is still one control tall.
        expect(e.select.top - e.first.top, `${at}: the switch's line is ${e.select.top - e.first.top}px before the dropdown`).toBeGreaterThanOrEqual(28);
      } else {
        expect(e.first.bottom - e.first.top, at).toBeCloseTo(28, 1);
        if (e.select) expect(Math.abs(middle(e.select) - middle(e.first)), `${at}: dropdown in its line`).toBeLessThanOrEqual(0.5);
      }
      if (e.width === "wide") {
        // Beside the text: on the title's first line.
        expect(e.first.left, at).toBeGreaterThanOrEqual(e.text.right);
        expect(Math.abs(middle(e.toggle) - middle(e.title)), `${at}: switch ${middle(e.toggle)}, title line ${middle(e.title)}`).toBeLessThanOrEqual(0.5);
      } else {
        // Wrapped under the text: 8px under it.
        expect(e.first.top - e.text.bottom, at).toBeCloseTo(8, 1);
      }
    }
    // Supplier settings: one part under another, 8px apart, each at its own width.
    expect(m.settings.display, theme).toBe("grid");
    for (let i = 1; i < m.settings.parts.length; i++) expect(m.settings.parts[i]!.top - m.settings.parts[i - 1]!.bottom, `${theme} supplier settings part ${i}`).toBeCloseTo(8, 1);
    expect(m.settings.parts.at(-1)!.right - m.settings.parts.at(-1)!.left, theme).toBeLessThan((m.settings.section.right - m.settings.section.left) / 2);
    // A supplier hire's approval keeps its own flow: Decline and Approve side by side.
    expect(m.approval.display, theme).toBe("block");
    expect(Math.abs(m.approval.decline.top - m.approval.approve.top), theme).toBeLessThanOrEqual(0.5);
    expect(m.approval.approve.left, theme).toBeGreaterThan(m.approval.decline.right);
  }
}, 60_000);
