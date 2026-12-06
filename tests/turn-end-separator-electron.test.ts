/**
 * A turn's end line in the chat look ("● Interrupted · Retry") puts its dot separator after the word only
 * when something follows it on the line: an interrupted turn that left an answer has no Retry, and its line
 * ended in a dangling "·". The real component and stylesheets, in an offscreen window, light and dark.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Line { readonly label: string; readonly separator: boolean; readonly after: readonly string[] }

it("puts a separator after the end line's word only when something follows it", async () => {
  const result = await measureInLook<Line[]>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TurnEndNotice } from './src/renderer/src/components/timeline/TurnEndNotice.tsx';
    const noop = () => {};
    const lines = [
      ['interrupted, answered', { end: { state: 'interrupted', cause: 'process_exit', resumable: false } }],
      ['interrupted, answered, retry offered', { end: { state: 'interrupted', cause: 'daemon_restart', resumable: true }, retry: noop }],
      ['interrupted, can continue', { end: { state: 'interrupted', cause: 'daemon_restart', resumable: true }, onContinue: noop }],
      ['interrupted, unanswered', { end: { state: 'interrupted', cause: 'connection', resumable: true }, retry: noop, unanswered: true }],
      ['failed', { end: { state: 'failed', message: 'The provider stopped answering.', code: 'provider_unavailable', retry: 'now', chatUsable: true }, retry: noop, changeModel: noop }],
      ['failed, no actions', { end: { state: 'failed', message: 'This session cannot run that model.', retry: 'never', chatUsable: true }, retry: noop }],
      ['failed, no words', { end: { state: 'failed', message: '', retry: 'never', chatUsable: true } }],
      ['model unavailable', { end: { state: 'failed', message: 'model unavailable', retry: 'now', chatUsable: true }, model: 'grok 4.6', retry: noop, changeModel: noop }],
      ['stopped', { end: { state: 'stopped', by: 'user' } }],
      ['stopped, retry', { end: { state: 'stopped', by: 'user' }, retry: noop }],
      ['no answer', { end: { state: 'done' }, unanswered: true }],
      ['no answer, retry', { end: { state: 'done' }, unanswered: true, retry: noop, changeModel: noop }],
    ];
    flushSync(() => createRoot(document.getElementById('root')).render(
      <div className="transcript-zone timeline-chat"><div className="transcript"><div className="transcript-inner">
        {lines.map(([label, props]) => <div className="tl-turn-cards" data-label={label} key={label}><TurnEndNotice {...props} /></div>)}
      </div></div></div>));
    const shown = element => { const box = element.getBoundingClientRect(); return getComputedStyle(element).display !== 'none' && box.width > 0 && box.height > 0; };
    window.measure = () => [...document.querySelectorAll('.tl-turn-cards')].map(cards => {
      const word = cards.querySelector('section > strong');
      const after = [];
      for (let next = word.nextElementSibling; next; next = next.nextElementSibling) if (shown(next)) after.push(next.textContent);
      const content = getComputedStyle(word, '::after').content;
      return { label: cards.dataset.label, separator: content !== 'none' && content !== 'normal' && content !== '""', after };
    });
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, lines] of Object.entries(result)) {
    expect(lines, theme).toHaveLength(12);
    for (const line of lines) expect(line.separator, `${theme}: ${line.label} (${line.after.join(", ")})`).toBe(line.after.length > 0);
    // The one this fixes: the answered interrupted turn's line is the word alone.
    expect(lines.find(line => line.label === "interrupted, answered"), theme).toEqual({ label: "interrupted, answered", separator: false, after: [] });
    expect(lines.find(line => line.label === "interrupted, can continue")!.after, theme).toEqual(["Continue"]);
    expect(lines.find(line => line.label === "failed")!.after, theme).toEqual(["The provider stopped answering. (provider_unavailable)", "Retry", "Change model"]);
  }
}, 60_000);

interface Wrapped {
  readonly lines: number; readonly firstOnWordLine: boolean; readonly wrapIndent: number; readonly wordIndent: number;
  readonly dotOnFirstLine: boolean; readonly retryOnLastLine: boolean; readonly overflow: boolean;
}

// Owner 2026-11-19, on a Gemini failure: a long message fell under the dot on a row of its own, and Retry
// fell to another row under it. The line is one paragraph: the message starts after the word, wraps under the
// word, the dot stays on the first line and the actions follow the last word.
it("wraps a long failure like prose: under its word, the dot on the first line, Retry after the last word", async () => {
  const result = await measureInLook<Wrapped>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TurnEndNotice } from './src/renderer/src/components/timeline/TurnEndNotice.tsx';
    const message = 'Interactive consent could not be obtained. Please run the agent in an interactive terminal to authenticate, or set it up for manual authentication, then try this chat again.';
    flushSync(() => createRoot(document.getElementById('root')).render(
      <div className="transcript-zone timeline-chat" style={{ width: '420px' }}><div className="transcript"><div className="transcript-inner">
        <div className="tl-turn-cards"><TurnEndNotice end={{ state: 'failed', message, retry: 'now', chatUsable: true }} retry={() => {}} /></div>
      </div></div></div>));
    window.measure = () => {
      const section = document.querySelector('.tl-end');
      const word = section.querySelector('strong').getBoundingClientRect();
      const text = section.querySelector('.tl-end-message').firstChild;
      const range = document.createRange();
      range.selectNodeContents(text);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
      const tops = [...new Set(rects.map(rect => Math.round(rect.top)))];
      const lineStart = top => Math.min(...rects.filter(rect => Math.round(rect.top) === top).map(rect => rect.left));
      const last = rects.filter(rect => Math.round(rect.top) === tops.at(-1));
      const retry = section.querySelector('button').getBoundingClientRect();
      const box = section.getBoundingClientRect();
      const dot = getComputedStyle(section, '::before');
      const dotMiddle = box.top + parseFloat(dot.top) + parseFloat(dot.height) / 2;
      const middle = rect => rect.top + rect.height / 2;
      return {
        lines: tops.length,
        firstOnWordLine: Math.abs(middle(rects[0]) - middle(word)) < 3,
        wrapIndent: Math.round(lineStart(tops[1]) - box.left),
        wordIndent: Math.round(word.left - box.left),
        dotOnFirstLine: Math.abs(dotMiddle - middle(word)) < 3,
        retryOnLastLine: Math.abs(middle(retry) - middle(last[0])) < 3 && retry.left >= Math.max(...last.map(rect => rect.right)),
        overflow: section.scrollWidth > section.clientWidth,
      };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, line] of Object.entries(result)) {
    expect(line.lines, theme).toBeGreaterThan(1);
    expect(line.wordIndent, theme).toBeGreaterThan(8);
    expect(line, theme).toEqual({ ...line, firstOnWordLine: true, wrapIndent: line.wordIndent, dotOnFirstLine: true, retryOnLastLine: true, overflow: false });
  }
}, 60_000);
