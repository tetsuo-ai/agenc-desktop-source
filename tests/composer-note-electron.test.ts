/** What a chat cannot use ("Wallet off") stands inside the text box beside its mode, never loose in the chat. */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

it("says what a chat cannot use inside the text box, and gives way in a narrow pane", async () => {
  const result = await measureInLook(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { Composer } from './src/renderer/src/components/Composer.tsx';
    import { settingsCache } from './src/renderer/src/settingsData.ts';
    settingsCache.plugins = { plugins: [], skills: [] };
    const root = createRoot(document.getElementById('root'));
    const over = () => { const row = document.querySelector('.composer-row'); return row.scrollWidth - row.clientWidth; };
    async function show(width, note) {
      flushSync(() => root.render(<div className="app"><main className="main" style={{ width }}>
        <Composer projectSessionId="a" running={false} onSend={() => false} onStop={() => {}} {...(note ? { note } : {})} />
      </main></div>));
      await new Promise(done => setTimeout(done, 60));
      if (!note) return { note: document.querySelector('.composer-note'), over: over() };
      const line = document.querySelector('.composer-note');
      const at = line.getBoundingClientRect(), box = document.querySelector('.composer-inner').getBoundingClientRect();
      const row = document.querySelector('.composer-row'), add = row.querySelector('.composer-icons').firstElementChild.getBoundingClientRect();
      return { text: line.textContent, title: line.title, afterTheFirst: at.left >= add.right,
        inside: at.left >= box.left && at.right <= box.right && at.top >= box.top && at.bottom <= box.bottom,
        sameRow: Math.abs((at.top + at.bottom) / 2 - (add.top + add.bottom) / 2) < 2, over: over() };
    }
    window.measure = async () => {
      window.agenc.timeline = document.documentElement.classList.contains('tl-look');
      const note = { text: 'Wallet off', detail: 'This chat uses Messages, so your wallet is off here.' };
      const out = {};
      for (const width of [900, 240]) {
        const without = await show(width), { over: more, ...line } = await show(width, note);
        out[width] = { ...line, none: without.note === null, widens: more > without.over };
      }
      return out;
    };
  `, { classic: "platform-mac", chat: LOOK_THEMES.dark });
  const placed = { text: "Wallet off", title: "This chat uses Messages, so your wallet is off here.",
    afterTheFirst: true, inside: true, sameRow: true, none: true, widens: false };
  const both = { 900: placed, 240: placed };
  expect(result).toEqual({ classic: both, chat: both });
}, 60_000);

it("leaves the open mode button its place and comes back when it has closed", async () => {
  const result = await measureInLook(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { Composer } from './src/renderer/src/components/Composer.tsx';
    import { settingsCache } from './src/renderer/src/settingsData.ts';
    settingsCache.plugins = { plugins: [], skills: [] };
    const root = createRoot(document.getElementById('root'));
    const modes = ['Ask for every tool', 'Plan without changes'].map(label => ({ value: label, label }));
    const chips = { modelLabel: 'V4 Flash', modelOptions: [], onPickModel: () => {},
      permissionLabel: 'Ask', permissionValue: modes[0].value, permissionOptions: modes, onPickPermission: () => {} };
    window.measure = async () => {
      window.agenc.timeline = document.documentElement.classList.contains('tl-look');
      flushSync(() => root.render(<div className="app"><main className="main" style={{ width: 900 }}>
        <Composer projectSessionId="a" running={false} onSend={() => false} onStop={() => {}} chips={chips}
          note={{ text: 'Messages only', detail: 'Messages and public Market only. No files, commands or wallet.' }} />
      </main></div>));
      const look = async () => {
        await new Promise(done => setTimeout(done, 500));
        const note = document.querySelector('.composer-note'), at = note.getBoundingClientRect(), button = document.querySelector('.permission-trigger').getBoundingClientRect();
        return { seen: getComputedStyle(note).visibility === 'visible', covered: at.left < button.right && button.left < at.right };
      };
      const press = () => flushSync(() => document.querySelector('.permission-trigger').click());
      const before = await look(); press();
      const open = await look(); press();
      return { before, open, after: await look() };
    };
  `, { classic: "platform-mac", chat: LOOK_THEMES.dark });
  const rest = { seen: true, covered: false };
  const each = { before: rest, open: { seen: false, covered: true }, after: rest };
  expect(result).toEqual({ classic: each, chat: each });
}, 60_000);
