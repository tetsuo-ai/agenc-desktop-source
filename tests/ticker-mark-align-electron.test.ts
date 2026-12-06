/**
 * The live line in the chat look ("[mark] searching · 9s") centres the AgenC mark on the middle of the verb's
 * lowercase letters. The row centres its items' boxes, and a text box centres on its ascent and descent, so a
 * box-centred mark stood 1.2px above the word at 12px (product decision, 2026-11-19: "searching no alineado con el logo").
 * The real component and stylesheets, in an offscreen window, light and dark.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Centres { readonly mark: number; readonly letters: number; readonly markLeft: number; readonly wordLeft: number }

it("centres the ticker's mark on the middle of the verb's lowercase letters", async () => {
  const result = await measureInLook<Centres>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { AgencTraceMark } from './src/renderer/src/components/timeline/AgencTraceMark.tsx';
    import { TransientActivityLabel } from './src/renderer/src/components/Transcript.tsx';
    flushSync(() => createRoot(document.getElementById('root')).render(
      <div className="transcript-zone timeline-chat streaming"><div className="transcript"><div className="transcript-inner">
        <div className="ticker-flow"><div className="turn-ticker">
          <span className="ticker-mark" aria-hidden="true"><AgencTraceMark /></span>
          <TransientActivityLabel text="searching" announce={false} />
          {" · 9s"}
        </div></div>
      </div></div></div>));
    window.measure = async () => {
      // The verb's line glides in: measure once it has landed.
      await new Promise(done => setTimeout(done, 400));
      const mark = document.querySelector('.ticker-mark svg').getBoundingClientRect();
      const ink = document.querySelector('.ticker-activity-line.in .ticker-activity-ink');
      // An empty inline-block sits on the baseline.
      const probe = document.createElement('span');
      probe.style.cssText = 'display:inline-block;width:0;height:0';
      ink.appendChild(probe);
      const baseline = probe.getBoundingClientRect().bottom;
      probe.remove();
      const style = getComputedStyle(ink);
      const context = document.createElement('canvas').getContext('2d');
      context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      const xHeight = context.measureText('x').actualBoundingBoxAscent;
      return { mark: (mark.top + mark.bottom) / 2, letters: baseline - xHeight / 2,
        markLeft: mark.left, wordLeft: ink.getBoundingClientRect().left };
    };
  `, { light: LOOK_THEMES.light, dark: LOOK_THEMES.dark });
  for (const [theme, centres] of Object.entries(result)) {
    expect(Math.abs(centres.mark - centres.letters), `${theme}: mark ${centres.mark}, letters ${centres.letters}`).toBeLessThanOrEqual(0.4);
    // The mark still leads the word on the same row.
    expect(centres.markLeft, theme).toBeLessThan(centres.wordLeft);
  }
}, 60_000);
