/**
 * Market's checkbox rows and stacked controls (product decision, 2026-12-03, Jobs > Working on > Open jobs: the "Choose open
 * jobs myself" box sat higher than its words, cramped under "Set up to take work", the list right under it). A box
 * is centred on its label's first line box, one gap from its words, and the whole label takes the click, also on
 * the second line of words that wrapped; only a box that can change looks clickable. Stacked rows of controls keep
 * one rhythm, and the open jobs end before the list under them. The real stylesheets and components, in an
 * offscreen window, light and dark, each on a new page clicked again.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Line { readonly top: number; readonly bottom: number }
interface Label {
  readonly where: string;
  readonly name: string;
  readonly disabled: boolean;
  readonly box: Line & { readonly left: number; readonly right: number };
  readonly line: Line;
  readonly words: Line & { readonly left: number };
  readonly lines: number;
  readonly labelCursor: string;
  readonly boxCursor: string;
}
interface Click { readonly hit: boolean; readonly lines: number }
interface Page {
  readonly labels: readonly Label[];
  readonly choose: Click & { readonly calls: readonly { readonly method: string; readonly params: unknown }[] };
  readonly supplier: Click & { readonly checked: boolean; readonly fieldset: boolean };
  readonly setupToBox: number;
  readonly sectionToList: number;
  readonly headingToSetup: number;
}

const middle = (b: Line) => (b.top + b.bottom) / 2;

it("centres market checkboxes on their first line, takes a click on wrapped words, and spaces the open jobs controls evenly", async () => {
  const result = await measureInLook<Page>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/market.css';
    import './src/renderer/src/components/market/seller-terms.css';
    import { MarketWorkerJobs } from './src/renderer/src/components/market/MarketWorkerJobs.tsx';
    import { ChildHireSettings } from './src/renderer/src/components/market/ChildHireCard.tsx';
    const usd = (cents) => ({ lamports: String(cents * 100000), usdCents: cents });
    const agent = (id, chooseOpenJobs) => ({ id, name: 'My assistant', scope: null, budgetCents: 0, address: 'Agent1111111111111111111111111111111111111',
      balance: usd(0), balanceKnown: true, held: usd(0), spent: usd(0), earned: usd(0),
      policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: { enabled: false, state: 'off', lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(0), offers: [], offer: null,
        offerCost: usd(40), wordsCost: usd(18), retired: false, retire: null, chooseOpenJobs }, createdAt: 1 });
    // What the panel asks Market: recorded, and never answered, so a choice that was sent stays saving.
    const calls = [];
    window.agenc.marketCall = (method, params) => { calls.push({ method, params }); return new Promise(() => {}); };
    const Page = () => (<>
      {/* Narrow: the words wrap under themselves (first, so they are on screen to be clicked). */}
      <div className="market-workspace" data-where="narrow" style={{ width: 200, margin: 0 }}>
        <MarketWorkerJobs agents={[agent('agent_2', false)]} supported refresh={() => {}} />
        <div className="market-setting"><ChildHireSettings seller="agent_2" initial={null} onSave={async () => {}} /></div>
      </div>
      <div className="market-workspace" data-where="wide" style={{ maxWidth: 640 }}>
        <section className="market-section market-section-first">
          <MarketWorkerJobs agents={[agent('agent_1', false)]} supported refresh={() => {}} />
          <div className="market-empty"><p>Nothing yet.</p></div>
        </section>
        <div className="market-setting"><ChildHireSettings seller="agent_1" initial={null} onSave={async () => {}} /></div>
      </div>
      {/* The wallet cannot change it: the box cannot be used. */}
      <div className="market-workspace" data-where="locked" style={{ maxWidth: 640 }}>
        <MarketWorkerJobs agents={[agent('agent_3', undefined)]} supported refresh={() => {}} />
      </div>
    </>);
    const words = (label) => {
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.textContent.trim() ? 1 : 3 });
      const range = document.createRange(); range.selectNodeContents(walker.nextNode());
      return [...range.getClientRects()].filter((r) => r.width > 0);
    };
    const lineCount = (rects) => new Set(rects.map((r) => Math.round(r.top))).size;
    // The label's first line box: where its words start, one line-height tall.
    const lineBox = (label) => {
      const b = label.getBoundingClientRect(); const cs = getComputedStyle(label);
      const top = b.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
      return { top, bottom: top + parseFloat(cs.lineHeight) };
    };
    const labelNamed = (where, name) => [...document.querySelectorAll('[data-where="' + where + '"] label')].find((l) => l.textContent.trim().replace(/\s+/g, ' ') === name);
    // A person's click on the words' last line, where the pointer finds it, committed at once.
    const clickWords = (label) => {
      const rects = words(label);
      const last = rects[rects.length - 1];
      const hit = document.elementFromPoint((last.left + last.right) / 2, (last.top + last.bottom) / 2);
      const onLabel = !!hit && (hit === label || (label.contains(hit) && hit.tagName !== 'INPUT'));
      if (onLabel) flushSync(() => hit.click());
      return { hit: onLabel, lines: lineCount(rects) };
    };
    // A new page in every theme, and the clicks again on it: nothing carries over from the theme before.
    let root = null;
    window.measure = async () => {
      if (root) flushSync(() => root.unmount());
      calls.length = 0;
      root = createRoot(document.getElementById('root'));
      flushSync(() => root.render(<Page />));
      const choose = clickWords(labelNamed('narrow', 'Choose open jobs myself'));
      const allow = labelNamed('narrow', 'Allow one supplier per job');
      const supplier = clickWords(allow);
      const clicked = { choose: { ...choose, calls: calls.slice() },
        supplier: { ...supplier, checked: allow.querySelector('input').checked, fieldset: !!allow.closest('section').querySelector('fieldset') } };
      const labels = [...document.querySelectorAll('label:has(> input[type=checkbox])')].map((label) => {
        const input = label.querySelector('input'); const box = input.getBoundingClientRect(); const rects = words(label);
        return { where: label.closest('[data-where]').dataset.where, name: label.textContent.trim().replace(/\s+/g, ' '), disabled: input.disabled,
          box: { top: box.top, bottom: box.bottom, left: box.left, right: box.right }, line: lineBox(label),
          words: { top: rects[0].top, bottom: rects[0].bottom, left: rects[0].left }, lines: lineCount(rects),
          labelCursor: getComputedStyle(label).cursor, boxCursor: getComputedStyle(input).cursor };
      });
      const section = document.querySelector('[data-where="wide"] section[aria-label="Open jobs"]');
      const heading = section.querySelector('h3').getBoundingClientRect();
      const setup = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Set up to take work').getBoundingClientRect();
      const label = section.querySelector('label').getBoundingClientRect();
      const list = document.querySelector('[data-where="wide"] .market-empty').getBoundingClientRect();
      return { labels, ...clicked, setupToBox: label.top - setup.bottom, sectionToList: list.top - section.getBoundingClientRect().bottom, headingToSetup: setup.top - heading.bottom };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, m] of Object.entries(result)) {
    const names = m.labels.map((l) => `${l.where}: ${l.name}`);
    expect(names, theme).toEqual(expect.arrayContaining(["narrow: Choose open jobs myself", "narrow: Allow one supplier per job",
      "narrow: Allow files the buyer approves for this supplier", "wide: Choose open jobs myself", "wide: Allow one supplier per job", "locked: Choose open jobs myself"]));
    for (const row of m.labels) {
      const at = `${theme} ${row.where} ${row.name}`;
      // The box beside its words, centred on the first line box (not on the words' bounds), one gap away.
      expect(row.box.right, at).toBeLessThanOrEqual(row.words.left);
      expect(Math.abs(middle(row.box) - middle(row.line)), `${at}: box ${middle(row.box)}, first line ${middle(row.line)}`).toBeLessThanOrEqual(0.5);
      expect(row.words.top, `${at}: the first line's words sit in that line box`).toBeGreaterThanOrEqual(row.line.top - 0.5);
      expect(row.words.bottom, at).toBeLessThanOrEqual(row.line.bottom + 0.5);
      expect(row.words.left - row.box.right, `${at}: gap`).toBeGreaterThanOrEqual(7);
      expect(row.words.left - row.box.right, `${at}: gap`).toBeLessThanOrEqual(9);
      if (row.where === "narrow") expect(row.lines, `${at}: the words wrap`).toBeGreaterThanOrEqual(2);
      // Only a box that can change looks clickable, and its words with it.
      expect(row.labelCursor, at).toBe(row.disabled ? "not-allowed" : "pointer");
      expect(row.boxCursor, at).toBe(row.disabled ? "not-allowed" : "pointer");
    }
    // A click on the second line of "Choose open jobs myself" reaches its box: the choice is sent, and while it saves
    // the box cannot be used. Where the wallet cannot change it, it cannot be used either.
    expect(m.choose.lines, theme).toBeGreaterThanOrEqual(2);
    expect(m.choose.hit, `${theme}: the pointer finds the label under its words`).toBe(true);
    expect(m.choose.calls, theme).toEqual([{ method: "work.choose", params: { agentId: "agent_2", manual: true } }]);
    expect(m.labels.find((l) => l.where === "narrow" && l.name === "Choose open jobs myself")?.disabled, theme).toBe(true);
    expect(m.labels.find((l) => l.where === "wide" && l.name === "Choose open jobs myself")?.disabled, theme).toBe(false);
    expect(m.labels.find((l) => l.where === "locked")?.disabled, theme).toBe(true);
    // A click on the second line of "Allow one supplier per job" ticks it, and its settings open in the same commit.
    expect(m.supplier.lines, theme).toBeGreaterThanOrEqual(2);
    expect(m.supplier.hit, theme).toBe(true);
    expect(m.supplier.checked, theme).toBe(true);
    expect(m.supplier.fieldset, theme).toBe(true);
    // One rhythm: the heading, the setup button and the checkbox row are as far apart as each other.
    expect(m.setupToBox, theme).toBeGreaterThanOrEqual(8);
    expect(Math.abs(m.setupToBox - m.headingToSetup), theme).toBeLessThanOrEqual(1);
    // The open jobs end before the list of jobs under them begins.
    expect(m.sectionToList, theme).toBeGreaterThanOrEqual(16);
  }
}, 60_000);
