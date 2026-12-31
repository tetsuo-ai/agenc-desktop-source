import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

it("scrolls the list of the settings in a window too low for it, down to its last line", async () => {
  const result = await measureInLook<{ hidden: boolean; reached: boolean; wide: boolean }>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { SettingsView } from './src/renderer/src/components/SettingsView.tsx';
    import { loadSettings } from './src/renderer/src/settings.ts';
    const snapshot = { status: 'connected', statusDetail: null, agencHome: '/fixture/agenc', homeDir: '/fixture', socketPath: '/fixture/daemon.sock',
      appVersion: '0.1.0-test', sessions: [], agents: [], providers: [], uptimeMs: 1, defaultProvider: 'grok', defaultModel: 'grok-4.6',
      activeTurns: [], pendingPermissions: [], pendingElicitations: [] };
    const known = { platform: 'linux', timeline: true };
    window.agenc = new Proxy(known, { get: (target, name) => name in target ? target[name]
      : typeof name === 'string' && /^on[A-Z]/.test(name) ? () => () => {} : () => new Promise(() => {}) });
    let root;
    window.measure = async () => {
      const place = document.getElementById('root');
      place.style.height = '430px';
      root ??= createRoot(place);
      flushSync(() => root.render(<SettingsView initialSection="general" snapshot={snapshot} settings={loadSettings()} avatarChoice={{ kind: 'default', index: 0 }}
        onChangeSettings={() => {}} onChangeAvatar={() => {}} onReconnect={async () => {}} onReloadDaemon={async () => {}} projectCwd="/fixture/project"
        onOpenPlugins={() => {}} onBack={() => {}} openaiAuthMode={null} openaiAuthModeKnown={true} credentialGeneration={0} openaiCredentialGeneration={0}
        onProviderCredentialChanged={() => {}} onOpenAiAuthRefresh={async () => {}} />));
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const nav = document.querySelector('.settings-nav'), last = [...nav.querySelectorAll('.side-item')].at(-1);
      const found = () => {
        const b = last.getBoundingClientRect(), at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return b.bottom <= nav.getBoundingClientRect().bottom && !!at && last.contains(at);
      };
      const hidden = last.textContent === 'About' && !found();
      // As the wheel does: only a box the app itself lets scroll.
      for (let box = last.parentElement; box && nav.contains(box); box = box.parentElement)
        if (/auto|scroll/.test(getComputedStyle(box).overflowY)) box.scrollTop = box.scrollHeight;
      const list = nav.querySelector('.side-top');
      return { hidden, reached: found(), wide: list.scrollWidth <= list.clientWidth };
    };
  `, { light: LOOK_THEMES.light.replace("platform-mac", "platform-linux"), mac: LOOK_THEMES.dark });
  for (const theme of ["light", "mac"]) expect(result[theme], theme).toEqual({ hidden: true, reached: true, wide: true });
}, 60_000);

it("puts the window buttons of Messages where they stand on every other page, on Linux only", async () => {
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  const strip = html.slice(html.indexOf('<div id="window-strip">'), html.indexOf("<main"));
  const result = await measureInLook<{ shell: number[][]; messages: number[][]; mac: number }>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { WindowControls } from './src/renderer/src/components/WindowControls.tsx';
    window.measure = async () => {
      const place = document.getElementById('root'), page = document.documentElement;
      const root = createRoot(place);
      flushSync(() => root.render(<div className="app"><main className="main"><div className="main-column"><div className="topbar"><span style={{ flex: 1 }} /><WindowControls /></div>
        <section className="panel market-workspace-panel" /></div></main></div>));
      page.style.setProperty('--window-chrome-height', '44px'); page.style.setProperty('--window-chrome-padding-top', '8px');
      const edge = document.querySelector('.panel').getBoundingClientRect().right;
      const from = (right) => (button) => { const b = button.getBoundingClientRect(); return [right - b.right, b.top, b.width, b.height]; };
      const top = document.querySelector('.app').getBoundingClientRect().top + document.querySelector('.app').clientTop;
      const shell = [...document.querySelectorAll('.win-btn')].map(from(edge)).map(([x, y, ...size]) => [x, y - top, ...size]);
      root.unmount();
      place.insertAdjacentHTML('beforebegin', ${JSON.stringify(strip)});
      const sheet = document.head.appendChild(document.createElement('style'));
      sheet.textContent = window.messagesCss;
      page.style.setProperty('--strip-height', '44px'); page.style.setProperty('--strip-padding', '8px');
      page.dataset.windowButtons = '';
      const messages = [...document.querySelectorAll('#window-buttons button')].map(from(document.getElementById('window-strip').getBoundingClientRect().right));
      delete page.dataset.windowButtons;
      const mac = document.getElementById('window-buttons').getBoundingClientRect().width;
      sheet.remove(); document.getElementById('window-strip').remove();
      return { shell, messages, mac };
    };
    window.messagesCss = ${JSON.stringify(readFileSync(new URL("../src/renderer/src/messages/messages.css", import.meta.url), "utf8").replace(/^@import.*$|^@font-face.*$/gm, ""))};
  `, { dark: LOOK_THEMES.dark.replace("platform-mac", "platform-linux") });
  expect(result.dark!.shell).toHaveLength(3);
  expect(result.dark!.messages).toEqual(result.dark!.shell);
  expect(result.dark!.mac).toBe(0);
}, 60_000);

it("leaves both buttons of a transfer where they are when its quote is refused, with the reason on a line under them", async () => {
  type Box = { left: number; top: number; right: number; bottom: number };
  type Place = { before: Box[]; after: Box[]; error: Box; line: number; sheet: Box; focus: boolean; click: boolean; details: Box | null };
  const result = await measureInLook<{ short: Place; long: Place }>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/market.css';
    import { TransferDecision, TransferOverview } from './src/renderer/src/components/market/ConnectedJobPanels.tsx';
    const overview = { network: 'mainnet', main: { address: 'main' }, agents: [] };
    const box = (node) => { const b = node.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
    const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const refused = async (words) => {
      const place = document.getElementById('root'), root = createRoot(place);
      window.agenc.marketCall = async () => ({ ok: false, error: { code: 'NOT_ENOUGH', message: words } });
      flushSync(() => root.render(<TransferOverview.Provider value={overview}><section className="panel market-workspace-panel"><div className="market-workspace"><div className="market-sheet">
        <p className="market-muted">Money sent out cannot be called back. Check the address one more time.</p>
        <div className="market-actions">
          <TransferDecision request={{ kind: 'withdraw', to: 'somebody', asset: 'USDC', amount: { units: '1000000' } }} refresh={() => {}} />
          <button type="button" className="market-button">Go back</button>
        </div>
      </div></div></section></TransferOverview.Provider>));
      await frames();
      // The sheet opens with a short movement of its own.
      await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
      const buttons = () => [...place.querySelectorAll('.market-actions .market-button')].map(box);
      const before = buttons();
      const review = place.querySelector('.market-transfer .market-button');
      review.focus(); review.click();
      for (let i = 0; i < 100 && !place.querySelector('.market-error'); i++) await frames();
      await frames();
      const error = place.querySelector('.market-error'), back = place.querySelector('.market-actions > .market-button'), b = back.getBoundingClientRect();
      const at = { before, after: buttons(), error: box(error), line: parseFloat(getComputedStyle(error).lineHeight), sheet: box(place.querySelector('.market-sheet')),
        focus: place.querySelector('.market-transfer').contains(document.activeElement), click: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === back,
        details: place.querySelector('.market-details') && box(place.querySelector('.market-details')) };
      root.unmount();
      return at;
    };
    window.measure = async () => ({ short: await refused('There is not enough USDC in your main balance.'),
      long: await refused('There is not enough USDC in your main balance. '.repeat(6).trim()) });
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark }, { widths: [900, 380], focused: true });
  for (const [name, { short, long }] of Object.entries(result)) for (const [kind, at] of Object.entries({ short, long })) {
    const say = `${name} ${kind}`;
    expect(at.before, say).toHaveLength(2);
    expect(at.after, say).toEqual(at.before);
    expect(at.error.top, say).toBeGreaterThanOrEqual(at.after[0]!.bottom);
    expect(at.error.left, say).toBe(at.after[0]!.left);
    expect(at.error.right, say).toBeLessThanOrEqual(at.sheet.right);
    expect(at.error.bottom, say).toBeLessThanOrEqual(at.sheet.bottom);
    expect(at.focus, say).toBe(true);
    expect(at.click, say).toBe(true);
    if (kind === "short") expect(at.error.bottom - at.error.top, say).toBeCloseTo(at.line, 0);
  }
}, 60_000);

it("moves nothing in the Hire list when it says how old it is", async () => {
  type Hire = { fresh: number[]; old: number[]; said: string; right: number; edge: number };
  const result = await measureInLook<Hire>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/market.css';
    import { ServiceBrowser } from './src/renderer/src/components/market/ServiceBrowser.tsx';
    const money = { lamports: '5000000', usdCents: 20 };
    const service = { listing: 'L'.repeat(32), name: 'Haiku Writer', summary: 'Writes a haiku.', description: null, category: null, tags: [], inputs: [], outputs: [], terms: [],
      details: 'ready', price: money, rating: null, ratingCount: 0, jobsDone: 0, provider: 'P'.repeat(32), deliverySecs: null };
    const search = (readAt, fee) => ({ services: [service], total: 1, fee, loading: false, loadingMore: false, error: null, query: '', filters: {}, readAt, pending: false,
      recordsUnavailable: false, hold: () => {}, setQuery: () => {}, setFilters: () => {}, reload: () => {}, refreshNow: () => {}, attend: () => {}, more: () => {} });
    window.measure = async () => {
      const place = document.getElementById('root'), root = createRoot(place), now = Date.now();
      const at = async (readAt, fee) => {
        flushSync(() => root.render(<section className="panel market-workspace-panel"><div className="market-workspace">
          <ServiceBrowser search={search(readAt, fee)} main={money} agents={[]} chatAgentId={null} onHired={() => {}} refresh={() => {}} Hire={() => null} Post={() => null} /></div></section>));
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        // The first drawing asks for the font. Measured before it is there, the lines are those of another one.
        await document.fonts.ready;
        // This page has no saved forms to read, and the line that says so comes a moment later. Only then is it complete.
        for (let frame = 0; frame < 600 && !place.querySelector('.market-error'); frame++) await new Promise(done => requestAnimationFrame(done));
        return ['.market-hire-top', '.market-hire-note', '.market-services'].map(name => place.querySelector(name).getBoundingClientRect().top);
      };
      const fresh = await at(now, money), old = await at(now - 14 * 60_000, money);
      const age = place.querySelector('.market-hire-age'), words = document.createRange();
      words.selectNodeContents(age);
      const line = words.getBoundingClientRect(), edge = place.querySelector('.market-services').getBoundingClientRect().right;
      const said = age.textContent;
      root.unmount();
      return { fresh, old, said, right: line.right, edge };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark }, { widths: [1200, 900, 700, 380] });
  for (const [name, at] of Object.entries(result)) {
    expect(at.said, name).toBe("Updated 14 minutes ago. Refresh");
    expect(at.old, name).toEqual(at.fresh);
    expect(at.right, name).toBeLessThanOrEqual(at.edge);
  }
}, 60_000);

it("draws the switch of Connections like every other switch, off and on, on the line of its title", async () => {
  type Look = { size: number[]; padding: string; track: string; knob: unknown[] };
  const result = await measureInLook<Record<"off" | "on", { own: Look; usual: Look; apart: number }>>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { ConnectionsSettings } from './src/renderer/src/components/connections/ConnectionsSettings.tsx';
    const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const look = (button) => {
      const b = button.getBoundingClientRect(), k = button.querySelector('span').getBoundingClientRect(), css = getComputedStyle(button), knob = getComputedStyle(button.querySelector('span'));
      return { size: [b.width, b.height], padding: css.padding + ' ' + css.borderRadius + ' ' + css.borderTopWidth, track: css.backgroundColor,
        knob: [k.width, k.height, k.left - b.left, k.top - b.top, knob.backgroundColor, knob.boxShadow] };
    };
    window.measure = async () => {
      const out = {}, place = document.getElementById('root');
      for (const on of [false, true]) {
        window.agenc.connectionPower = async () => ({ supported: true, keepAwake: on });
        const root = createRoot(place);
        flushSync(() => root.render(<div className="settings-app"><ConnectionsSettings projectCwd={null} /><div className="setting-row"><button className={'switch ' + (on ? 'on' : '')}><span className="knob" /></button></div></div>));
        for (let i = 0; i < 60 && !place.querySelector('.connections-row [role=switch]:enabled'); i++) await frames();
        await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
        const own = place.querySelector('.connections-row [role=switch]'), title = own.closest('.connections-row').querySelector('span').getClientRects()[0], b = own.getBoundingClientRect();
        out[on ? 'on' : 'off'] = { own: look(own), usual: look(place.querySelector('.setting-row .switch')), apart: Math.abs((title.top + title.bottom) / 2 - (b.top + b.bottom) / 2) };
        root.unmount();
      }
      return out;
    };
  `);
  for (const [theme, states] of Object.entries(result)) for (const state of ["off", "on"] as const) {
    expect(states[state].own, `${theme} ${state}`).toEqual(states[state].usual);
    expect(states[state].apart, `${theme} ${state}`).toBeLessThan(1);
  }
}, 60_000);
