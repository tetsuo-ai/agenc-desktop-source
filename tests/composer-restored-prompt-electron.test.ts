/**
 * A restore puts the removed prompt back in the composer. Restoring, undoing and restoring again landed the
 * same prompt twice, so the draft held the instruction two times (found by the Linux rollback e2e, 2026-11-19).
 * A restored prompt already in the draft as its own paragraph is not added again; anything else still is.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Drafts { readonly once: string; readonly again: string; readonly other: string; readonly composed: string }

it("adds a restored prompt to the draft once, however often the same restore lands", async () => {
  const result = await measureInLook<Drafts>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { Composer } from './src/renderer/src/components/Composer.tsx';
    import { settingsCache } from './src/renderer/src/settingsData.ts';
    settingsCache.plugins = { plugins: [], skills: [] };
    const root = createRoot(document.getElementById('root'));
    const draft = () => document.querySelector('.composer textarea').value;
    const settle = () => new Promise(done => setTimeout(done, 60));
    async function land(inject) {
      flushSync(() => root.render(<div className="app"><main className="main">
        <Composer running={false} onSend={() => false} onStop={() => {}} inject={inject} onInjectConsumed={() => {}} />
      </main></div>));
      await settle();
      return draft();
    }
    window.measure = async () => {
      const prompt = 'Change alpha to beta in notes.txt';
      const once = await land({ text: prompt, nonce: 1, restoredPrompt: true });
      const again = await land({ text: prompt, nonce: 2, restoredPrompt: true });
      const other = await land({ text: 'Then run the tests', nonce: 3, restoredPrompt: true });
      // Text put in the box any other way still adds up as before.
      const composed = await land({ text: 'Then run the tests', nonce: 4 });
      return { once, again, other, composed };
    };
  `, { light: LOOK_THEMES.light });
  const prompt = "Change alpha to beta in notes.txt";
  expect(result.light).toEqual({
    once: prompt,
    again: prompt,
    other: `${prompt}\n\nThen run the tests`,
    composed: `${prompt}\n\nThen run the tests\n\nThen run the tests`,
  });
}, 60_000);
