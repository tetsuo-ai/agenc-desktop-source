/**
 * Settings > Providers > DeepSeek, a tester's screenshot (2026-11-20): the Sub-agents row's effort menu opened
 * down inside the provider card, which clips what it holds (its open and close animate its height), so only
 * "Low" showed. Every open Select now draws its menu on a fixed layer that stays in the window, above its trigger
 * when there is no room below. Here the real card, disclosure and row stand at the bottom of the window and at its
 * top, with another open card right under it, in both looks, light and dark: each menu's box is inside the window,
 * every choice in it can be seen whole and clicked, and its keys and focus work as before.
 */
import { expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

interface Shown {
  readonly side: string | null;
  readonly inWindow: boolean;
  readonly labels: readonly string[];
  readonly seen: readonly string[];
  readonly whole: boolean;
  readonly focused: string | null;
  readonly afterArrow: string | null;
  readonly closedOnEscape: boolean;
  readonly focusBack: boolean;
}

it("shows every choice of a provider card's menu inside the window, at the bottom and at the top of a page", async () => {
  const result = await measureInLook<{ bottom: Shown; top: Shown; picked: string | null }>(String.raw`
    import React, { useRef } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import './src/renderer/src/components/provider-connections.css';
    import './src/renderer/src/components/settings-selectors.css';
    import { ProviderCardDisclosure } from './src/renderer/src/components/ProviderCardDisclosure.tsx';
    import { SubagentLimitLine } from './src/renderer/src/components/SubagentLimitLine.tsx';

    let picked = null;
    function Card({ id }) {
      const trigger = useRef(null);
      return (
        <div className="prov-row-wrap prov-card open" data-provider={id}>
          <button ref={trigger} type="button" className="prov-row">DeepSeek</button>
          <ProviderCardDisclosure open={true} id={id + '-detail'} triggerRef={trigger}>
            <div className="prov-line"><div className="prov-line-text"><div className="prov-line-title">API key</div></div></div>
            <SubagentLimitLine provider="deepseek" providerName={id} limit={{}} saving={false} error={null}
              onChange={(field, value) => { picked = field + ':' + value; }} />
          </ProviderCardDisclosure>
        </div>
      );
    }
    const root = createRoot(document.getElementById('root'));
    const settle = (ms = 120) => new Promise(done => setTimeout(done, ms));
    const key = (target, name) => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    const label = (option) => option.querySelector('.select-option-label').textContent.trim();
    const focusedLabel = () => document.activeElement?.getAttribute('role') === 'option' ? label(document.activeElement) : null;

    async function open(name) {
      const trigger = document.querySelector('.select-trigger[aria-label="Sub-agent effort on ' + name + '"]');
      trigger.click();
      await settle(400);
      const menu = trigger.closest('.select').querySelector('.select-menu');
      const box = menu.getBoundingClientRect();
      const options = [...menu.querySelectorAll('[role="option"]')];
      const seen = options.filter(option => {
        const r = option.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit !== null && option.contains(hit);
      }).map(label);
      // Every label whole: none cut to an ellipsis by the width the menu keeps on its layer.
      const whole = options.every(option => {
        const text = option.querySelector('.select-option-label');
        const words = document.createRange();
        words.selectNodeContents(text);
        return words.getBoundingClientRect().width <= text.getBoundingClientRect().width + 0.01;
      });
      const focused = focusedLabel();
      key(document.activeElement, 'ArrowDown');
      const afterArrow = focusedLabel();
      key(document.activeElement, 'Escape');
      await settle(200);
      return {
        side: menu.getAttribute('data-side'),
        inWindow: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
        labels: options.map(label),
        whole,
        seen, focused, afterArrow,
        closedOnEscape: trigger.closest('.select').querySelector('.select-menu') === null,
        focusBack: document.activeElement === trigger,
      };
    }

    // The app's zoom gives the menu a width with a fraction under a half (the live DeepSeek menu read "L..."), and so does
    // this spacing here: a menu kept at its rounded width cuts its widest label short.
    const fraction = document.createElement('style');
    fraction.textContent = '.select-option-label { letter-spacing: 0.239px; }';
    document.head.append(fraction);

    window.measure = async () => {
      window.agenc.timeline = document.documentElement.classList.contains('tl-look');
      flushSync(() => root.render(
        <div className="app settings-app"><main className="main"><section className="panel settings-panel">
          <div className="settings-scroll" style={{ height: innerHeight + 'px', overflow: 'auto' }}>
            {/* Open cards stack at one height: the one right under Top would cover Top's menu. */}
            <div className="prov-list"><Card id="Top" /><Card id="Next" /></div>
            <div className="spacer" />
            <div className="prov-list"><Card id="Bottom" /></div>
          </div>
        </section></main></div>
      ));
      await settle(500);
      // The bottom card's row stands just above the window's bottom edge, as on a short window.
      const spacer = document.querySelector('.spacer');
      const lowest = document.querySelector('.select-trigger[aria-label="Sub-agent effort on Bottom"]').getBoundingClientRect();
      spacer.style.height = Math.max(0, spacer.offsetHeight + innerHeight - 24 - lowest.bottom) + 'px';
      await settle(200);
      const bottom = await open('Bottom');
      const top = await open('Top');
      // A click on a choice still picks it.
      document.querySelector('.select-trigger[aria-label="Sub-agent effort on Bottom"]').click();
      await settle(300);
      [...document.querySelectorAll('.select-menu [role="option"]')].find(option => label(option) === 'High').click();
      await settle(200);
      return { bottom, top, picked };
    };
  `, { classic: "platform-mac", classicDark: "platform-mac theme-dark", chat: LOOK_THEMES.light, chatDark: LOOK_THEMES.dark });
  for (const [look, shown] of Object.entries(result)) {
    const labels = shown.bottom.labels;
    expect(labels.length, look).toBeGreaterThan(1);
    // At the bottom of the window it opens above the row, all of it in the window and none of it clipped by the card.
    expect(shown.bottom, look).toMatchObject({ side: "top", inWindow: true, seen: labels, whole: true, focused: labels[0], afterArrow: labels[1],
      closedOnEscape: true, focusBack: true });
    // With room below it opens below, as before.
    expect(shown.top, look).toMatchObject({ side: "bottom", inWindow: true, seen: shown.top.labels, whole: true, focused: labels[0], afterArrow: labels[1],
      closedOnEscape: true, focusBack: true });
    expect(shown.picked, look).toBe("effort:high");
  }
}, 90_000);
