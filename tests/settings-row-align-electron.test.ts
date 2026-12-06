/**
 * One settings row for the whole app (product decision, 2026-12-03, Settings > Market > "Agent for paid jobs"): the title and
 * its description on the left, the control on the right centred on the title's first line however long the text
 * under it is, and an inline form (a key field with its buttons) in one row under the description, the field
 * taking the free width and the buttons as tall as the field, on one line with it. Narrow, the buttons go under
 * the field, and a row with a form stacks: its control comes under the text, never over it. What went wrong spans
 * the row under the form. Settings' own layout (its nav, its panel) and the real Settings > Market, in an offscreen
 * window 900, 640 and 380px wide, light and dark; at each, a new page opens both forms again through clicks the
 * pointer has to reach (the Solana choice and its option included).
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Box { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number; readonly height: number; readonly width: number }
interface FormRow {
  readonly name: string;
  readonly title: number;
  readonly text: Box;
  readonly control: Box;
  readonly choice: Box;
  readonly label: Box | null;
  readonly input: Box;
  readonly buttons: readonly Box[];
  readonly form: Box;
  readonly error: Box;
  readonly errorLines: number;
  readonly inside: number;
}
interface Page {
  readonly width: number;
  readonly hits: readonly { readonly what: string; readonly ok: boolean; readonly found: string }[];
  readonly rows: readonly { readonly name: string; readonly title: number; readonly titleOnly: boolean; readonly text: Box; readonly control: Box }[];
  readonly forms: readonly FormRow[];
}

const centre = (b: Box) => (b.top + b.bottom) / 2;
const overlap = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

it("centres each settings control on its title's first line, keeps the key forms under their row, and stacks a form row when narrow", async () => {
  const result = await measureInLook<Page>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/src/components/settings-audit.css';
    import './src/renderer/src/components/settings-surfaces.css';
    import './src/renderer/src/components/settings-selectors.css';
    import { Select } from './src/renderer/src/components/Select.tsx';
    import { MarketSettings } from './src/renderer/src/components/market/MarketSettings.tsx';
    // A refusal long enough to run over several lines, as a provider's own answer can.
    const REFUSAL = 'The provider refused this key. It answered that the key has no access to the models paid jobs use, so nothing was saved. Check the key in your account with the provider, then paste it here again.';
    const paid = { choice: 'codex-api', available: true, codexAvailable: true, chatgptConfigured: false };
    Object.assign(window.agenc, {
      marketConnection: () => Promise.resolve({ saved: null, environment: null }),
      marketEarning: () => Promise.resolve({ takeJobs: true, environment: null, effective: 'open', room: { available: true }, paidAgent: paid }),
      onMarketEarning: () => () => {},
      marketSetPaidAgent: () => Promise.resolve({ ok: false, message: REFUSAL }),
      marketSetConnection: () => Promise.resolve({ ok: false, message: REFUSAL }),
    });
    const row = (name, desc, control) => (
      <div className="setting-row" data-row={name}>
        <div className="setting-text">
          <div className="setting-title">{name}</div>
          {desc.map((line) => <div key={line} className="setting-desc">{line}</div>)}
        </div>
        <div className="setting-control">{control}</div>
      </div>);
    // Settings' own frame: the nav beside the panel, so a narrow window leaves the rows as little room as it does in the app.
    const Page = () => (
      <div className="app settings-app">
        <aside className="sidebar settings-nav"><div className="side-top"><nav className="side-nav">
          <button className="side-item"><span className="label">Back to app</span></button>
        </nav></div></aside>
        <main className="main"><div className="main-column"><div className="topbar" />
          <section className="panel settings-panel"><div className="settings-scroll">
            <h1 className="settings-heading">Rows</h1>
            <div className="settings-group">
              {row('Switch', ['One line under the title.'], <button type="button" role="switch" aria-checked="true" className="switch on"><span className="knob" /></button>)}
              {row('Choice', ['A description long enough to run onto a second line under the title, so the row is taller than its control and the control has to sit on the first line.', 'And one more line.'],
                <Select ariaLabel="Choice" value="a" options={[{ value: 'a', label: 'AgenC connection' }]} onChange={() => {}} />)}
              {row('Button', ['One line.'], <button type="button" className="btn-secondary">Remove the room</button>)}
              {row('Title only', [], <button type="button" className="btn-secondary">Open</button>)}
            </div>
            <MarketSettings />
          </div></section>
        </div></main>
      </div>);
    const until = async (find, what) => {
      for (let frame = 0; frame < 600; frame++) {
        const found = find();
        if (found) return found;
        await new Promise((done) => requestAnimationFrame(done));
      }
      throw new Error('Never shown: ' + what);
    };
    const type = (field, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // A person's click: the control is scrolled into view, the pointer must find it (not something covering or
    // clipping it), and what the click changes commits at once (flushSync).
    const press = (hits, element, what) => {
      if (!element) { hits.push({ what, ok: false, found: 'no such control' }); return false; }
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const b = element.getBoundingClientRect();
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      const ok = !!hit && (hit === element || element.contains(hit));
      hits.push({ what, ok, found: hit ? hit.outerHTML.slice(0, 120) : 'nothing' });
      if (ok) flushSync(() => hit.click());
      return ok;
    };
    // Both key forms open at this width as they do for a person, and each gets the long refusal back; only the
    // refusal waits, for the answer to come back.
    const open = async (hits) => {
      const paidRow = await until(() => document.querySelector('.market-paid-agent'), 'Agent for paid jobs');
      if (!press(hits, [...paidRow.querySelectorAll('button')].find((b) => b.textContent === 'Replace login'), 'Replace login')) return;
      const paidForm = paidRow.querySelector('form');
      if (!paidForm) throw new Error('Replace login did not open the key form in its own commit.');
      paidForm.querySelector('input').value = 'sk-refused';
      if (!press(hits, paidForm.querySelector('button[type="submit"]'), 'Save login')) return;
      await until(() => paidRow.querySelector('[role="alert"]'), 'the paid agent refusal');
      const solana = await until(() => document.querySelector('.market-connection .select-trigger') && document.querySelector('.market-connection'), 'Solana connection');
      if (!press(hits, solana.querySelector('.select-trigger'), 'the Solana choice')) return;
      if (!press(hits, [...solana.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Your own key')), 'Your own key')) return;
      const solanaForm = solana.querySelector('form');
      if (!solanaForm) throw new Error('Your own key did not open the key form in its own commit.');
      flushSync(() => type(solanaForm.querySelector('input'), 'refused-key'));
      if (!press(hits, solanaForm.querySelector('button[type="submit"]'), 'Save')) return;
      await until(() => solana.querySelector('[role="alert"]'), 'the Solana refusal');
    };
    const box = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, width: b.width }; };
    const firstLine = (e) => { const r = document.createRange(); r.selectNodeContents(e.firstChild); return r.getClientRects()[0]; };
    const lines = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((rect) => Math.round(rect.top))).size; };
    const middle = (b) => (b.top + b.bottom) / 2;
    const formRow = (name, row) => {
      const form = row.querySelector(':scope > form');
      const error = row.querySelector(':scope > [role="alert"]');
      const label = form.querySelector('label');
      return { name, title: middle(firstLine(row.querySelector('.setting-title'))), text: box(row.querySelector(':scope > .setting-text')),
        control: box(row.querySelector(':scope > .setting-control')), choice: box(row.querySelector(':scope > .setting-control > :last-child')),
        label: label ? box(label) : null, input: box(form.querySelector('input')), buttons: [...form.querySelectorAll('button')].map(box), form: box(form),
        error: box(error), errorLines: lines(error), inside: row.getBoundingClientRect().bottom - parseFloat(getComputedStyle(row).paddingBottom) };
    };
    // A new page for every theme and width: the forms open again there, at that width.
    let root = null;
    window.measure = async () => {
      if (root) flushSync(() => root.unmount());
      root = createRoot(document.getElementById('root'));
      flushSync(() => root.render(<Page />));
      const hits = [];
      await open(hits);
      if (hits.some((hit) => !hit.ok)) return { width: window.innerWidth, hits, rows: [], forms: [] };
      const rows = [...document.querySelectorAll('[data-row]')].map((r) => ({ name: r.dataset.row, title: middle(firstLine(r.querySelector('.setting-title'))),
        titleOnly: !r.querySelector('.setting-desc'), text: box(r.querySelector('.setting-text')), control: box(r.querySelector('.setting-control > *')) }));
      return { width: window.innerWidth, hits, rows,
        forms: [formRow('Agent for paid jobs', document.querySelector('.market-paid-agent')), formRow('Solana connection', document.querySelector('.market-connection'))] };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark }, { widths: [900, 640, 380] });
  expect(Object.keys(result).sort()).toEqual(["dark 380", "dark 640", "dark 900", "light 380", "light 640", "light 900"]);
  for (const [variant, m] of Object.entries(result)) {
    expect(m.width, variant).toBe(Number(variant.split(" ")[1]));
    // Every control the forms open through was where the pointer finds it, at this width.
    for (const hit of m.hits) expect(hit.ok, `${variant}: ${hit.what} is covered or clipped; the pointer finds ${hit.found}`).toBe(true);
    expect(m.hits.map((hit) => hit.what), variant).toEqual(["Replace login", "Save login", "the Solana choice", "Your own key", "Save"]);
    const narrow = m.width <= 700;
    for (const row of m.rows) {
      // On the title's first line beside the text, or (narrow) under the text with a gap: never over it. A row with
      // only its title keeps title and control in its middle (the same line while the title is one line).
      const line = row.titleOnly ? centre(row.text) : row.title;
      const beside = Math.abs(centre(row.control) - line) <= 1 && row.control.left >= row.text.right - 0.5;
      const under = row.control.top >= row.text.bottom + 8;
      expect(beside || (narrow && under), `${variant} ${row.name}: control ${JSON.stringify(row.control)}, line ${line}, text ${JSON.stringify(row.text)}`).toBe(true);
      if (!narrow) expect(beside, `${variant} ${row.name}`).toBe(true);
    }
    for (const f of m.forms) {
      const at = `${variant} ${f.name}`;
      // Nothing in the row covers anything else: its text, its control, the form and the refusal.
      const parts = { text: f.text, control: f.control, form: f.form, error: f.error };
      for (const [a, boxA] of Object.entries(parts)) for (const [b, boxB] of Object.entries(parts)) {
        if (a < b) expect(overlap(boxA, boxB), `${at}: ${a} ${JSON.stringify(boxA)} and ${b} ${JSON.stringify(boxB)} overlap`).toBe(false);
      }
      if (narrow) {
        // Stacked: the choice under the text with a gap, then the form under the choice.
        expect(f.control.top - f.text.bottom, `${at}: gap above the choice`).toBeGreaterThanOrEqual(8);
        expect(f.form.top - f.control.bottom, `${at}: gap above the form`).toBeGreaterThanOrEqual(8);
      } else {
        // Wide: the choice stays on the title's line while the form opens under the description.
        expect(Math.abs(centre(f.choice) - f.title), `${at}: choice ${centre(f.choice)}, title ${f.title}`).toBeLessThanOrEqual(1);
        expect(f.form.top, at).toBeGreaterThanOrEqual(Math.max(f.text.bottom, f.control.bottom));
      }
      // The sentence is a line of its own, above the field, never squeezed beside it.
      if (f.label !== null) {
        expect(f.label.bottom, at).toBeLessThanOrEqual(f.input.top);
        expect(f.label.width, at).toBeGreaterThan(f.form.width * 0.9);
      }
      // The buttons are as tall as the field, beside it on its line or under it, never half on it.
      for (const button of f.buttons) {
        expect(Math.abs(button.height - f.input.height), `${at}: button height`).toBeLessThanOrEqual(0.5);
        const onLine = Math.abs(button.top - f.input.top) <= 0.5 && button.left > f.input.right;
        expect(onLine || button.top >= f.input.bottom, `${at}: button ${JSON.stringify(button)}, field ${JSON.stringify(f.input)}`).toBe(true);
        if (m.width === 900) expect(onLine, `${at}: wide, the buttons sit beside the field`).toBe(true);
        if (m.width === 380) expect(button.top, `${at}: narrow, the buttons go under the field`).toBeGreaterThanOrEqual(f.input.bottom);
      }
      if (m.width === 900) {
        const used = f.input.width + f.buttons.reduce((sum, b) => sum + b.width, 0);
        expect(f.form.width - used, `${at}: free width`).toBeLessThan(8 * (f.buttons.length + 1));
      }
      if (m.width === 380) expect(f.input.width, at).toBeGreaterThan(f.form.width - 1);
      // The refusal: under the form, across the row, over several lines, inside the row's padding.
      expect(f.error.top - f.form.bottom, `${at}: gap above the refusal`).toBeGreaterThanOrEqual(6);
      expect(Math.abs(f.error.left - f.form.left), at).toBeLessThanOrEqual(1);
      expect(f.error.width, at).toBeGreaterThan(f.form.width - 1);
      expect(f.errorLines, at).toBeGreaterThanOrEqual(2);
      expect(f.error.bottom, at).toBeLessThanOrEqual(f.inside + 0.5);
    }
  }
}, 90_000);
