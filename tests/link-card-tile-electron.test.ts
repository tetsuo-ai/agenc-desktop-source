/**
 * A link card's icon tile in the chat look stands off the card in light, dark and both glass themes: the
 * app's white tint drew it white on the light card, where it vanished. The real card and stylesheets, in an
 * offscreen window; the tile's colour is read over the card's and compared by WCAG contrast.
 */
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

interface Tile { readonly card: number[]; readonly tile: number[]; readonly glyph: number[] }

const luminance = (rgb: readonly number[]) => {
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

it("keeps the link card's icon tile visible on the card, and its icon readable on the tile, in every theme", async () => {
  const result = await measureInLook<Tile>(String.raw`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { LinkCard } from './src/renderer/src/components/LinkCard.tsx';
    flushSync(() => createRoot(document.getElementById('root')).render(
      <div className="transcript-zone timeline-chat"><div className="transcript"><div className="transcript-inner">
        <div className="msg-assistant"><LinkCard target="/w/project/dist/report.html" onOpenInPane={() => {}} linkPreviews={false} /></div>
      </div></div></div>));
    const rgba = text => { const [r, g, b, a = 1] = text.match(/[\d.]+/g).map(Number); return [r, g, b, a]; };
    // A colour drawn over another, as the screen shows it.
    const over = (top, under) => top.slice(0, 3).map((value, i) => Math.round(value * top[3] + under[i] * (1 - top[3])));
    window.measure = () => {
      const card = document.querySelector('.link-card'), tile = card.querySelector('.link-card-icon');
      const page = rgba(getComputedStyle(document.body).backgroundColor);
      const cardColour = over(rgba(getComputedStyle(card).backgroundColor), page[3] === 0 ? [255, 255, 255, 1] : page);
      const tileColour = over(rgba(getComputedStyle(tile).backgroundColor), cardColour);
      return { card: cardColour, tile: tileColour, glyph: rgba(getComputedStyle(tile.querySelector('svg')).color).slice(0, 3) };
    };
  `);
  expect(Object.keys(result)).toEqual(["light", "dark", "glass", "glassLight"]);
  for (const [theme, { card, tile, glyph }] of Object.entries(result)) {
    const context = `${theme}: card ${card}, tile ${tile}, icon ${glyph}`;
    // As far off the card as the dark theme's tile always was (1.24 there): the light one was 1.01.
    expect(contrast(tile, card), context).toBeGreaterThanOrEqual(1.15);
    expect(contrast(glyph, tile), context).toBeGreaterThanOrEqual(3);
  }
}, 60_000);
