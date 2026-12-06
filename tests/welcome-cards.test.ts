/**
 * The two choices and the line that walks them.
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CyclingDescription, WelcomeCards } from "../src/renderer/src/components/WelcomeCards.js";
import {
  WELCOME_CARDS,
  splitAccent,
  advanceCycle,
  cycleIndexAt,
  settleCycle,
} from "../src/renderer/src/welcomeCards.js";

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** The dark card, and the light card: 3.5% black over the white pane. */
const DARK_CARD = "#0b0c0f";
const LIGHT_CARD = "#f6f6f6";

describe("the two choices", () => {
  it("offers a local model and your own key, in the order the screen shows them, and no AgenC sign-in", () => {
    expect(WELCOME_CARDS.map((card) => card.id)).toEqual([
      "local",
      "key",
    ]);
    for (const card of WELCOME_CARDS) {
      expect(`${card.title} ${card.note} ${card.description}`.toLowerCase()).not.toMatch(/credits|sign-in|sign in|agenc/);
    }
  });

  it("keeps every description to one short line", () => {
    // Six to eight words, so it fits one line at the tagline's size.
    for (const card of WELCOME_CARDS) {
      const words = card.description.trim().split(/\s+/);
      expect(words.length, card.id).toBeGreaterThanOrEqual(6);
      expect(words.length, card.id).toBeLessThanOrEqual(8);
    }
  });

  it("writes every user-facing string without an em dash", () => {
    for (const card of WELCOME_CARDS) {
      expect(`${card.title} ${card.note} ${card.description}`).not.toContain(
        "—",
      );
    }
  });

  it("promises nothing about the local card that the flow does not do", () => {
    // The flow asks models.agenc.ag for the ranking and downloads the model
    // from ollama.com, so "no cloud" was not true; and it offers three models
    // to choose from, so "best" was a claim rather than a description.
    const local = WELCOME_CARDS.find((card) => card.id === "local");
    const copy = `${local?.title} ${local?.note} ${local?.description}`.toLowerCase();
    expect(copy).not.toMatch(/no cloud|\bbest\b/);
    // A few gigabytes come off the internet; the line says so.
    expect(local?.description).toMatch(/\bdownload\b/);
  });

  it("names the brand in no description", () => {
    for (const card of WELCOME_CARDS) {
      expect(card.description.toLowerCase()).not.toContain("agenc");
    }
  });

  it("ends every description on the word worth colouring", () => {
    // Only the last word takes the accent, so a line ending in "for" or
    // "needed" puts the card's colour on a preposition.
    const filler = new Set([
      "for", "needed", "once", "a", "the", "you", "your", "to", "of", "in",
      "on", "with", "and", "it", "is", "at", "by",
    ]);
    for (const card of WELCOME_CARDS) {
      const last = splitAccent(card.description).tail.replace(/[^a-z-]/gi, "");
      expect(filler.has(last.toLowerCase()), `${card.id}: "${last}"`).toBe(false);
    }
  });

  it("splits the line so the sentence stays white", () => {
    const { head, tail } = splitAccent("free hosted models, one quick sign-in");
    expect(head).toBe("free hosted models, one quick ");
    expect(tail).toBe("sign-in");
    // A single word is all accent and no sentence, rather than losing a word.
    expect(splitAccent("hardware")).toEqual({ head: "", tail: "hardware" });
  });

  it("gives each card its own colour", () => {
    const accents = new Set(WELCOME_CARDS.map((card) => card.accent));
    expect(accents.size).toBe(WELCOME_CARDS.length);
  });

  it("keeps the accent word readable on its card in both themes", () => {
    // The accented word is text, and at the narrow layout's 22px it needs
    // 4.5:1. The dark accents on a white card measured 1.4 to 2.1:1.
    for (const card of WELCOME_CARDS) {
      expect(contrast(card.accent, DARK_CARD), `${card.id} dark`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(card.lightAccent, LIGHT_CARD), `${card.id} light`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("what a screen reader hears", () => {
  it("does not announce the rotating line", () => {
    // A live region that changes every 3.6 seconds interrupts whatever the
    // user is reading, forever, until a card is chosen. The WAI carousel
    // pattern turns announcements off while a rotation runs by itself.
    const markup = renderToStaticMarkup(createElement(CyclingDescription, { paused: false }));
    expect(markup).not.toContain("aria-live");
    expect(markup).toContain('aria-hidden="true"');
  });

  it("gives every card its description instead", () => {
    const markup = renderToStaticMarkup(createElement(WelcomeCards, { onChoose: () => {} }));
    for (const card of WELCOME_CARDS) {
      const id = `welcome-card-description-${card.id}`;
      expect(markup, card.id).toContain(`aria-describedby="${id}"`);
      expect(markup, card.id).toContain(`id="${id}"`);
      expect(markup, card.id).toContain(card.description);
    }
  });
});

describe("the cycle under the cards", () => {
  it("walks the cards and wraps", () => {
    expect(cycleIndexAt(0, 3)).toBe(0);
    expect(cycleIndexAt(2, 3)).toBe(2);
    expect(cycleIndexAt(3, 3)).toBe(0);
    expect(cycleIndexAt(7, 3)).toBe(1);
  });

  it("never divides by an empty list", () => {
    expect(cycleIndexAt(4, 0)).toBe(0);
  });

  it("holds the outgoing line while the next one arrives", () => {
    // Both are on screen for one fade: the old one leaves upward while the
    // new one rises into its place.
    const first = advanceCycle({ current: 0, leaving: null }, 3);
    expect(first).toEqual({ current: 1, leaving: 0 });
    expect(settleCycle(first)).toEqual({ current: 1, leaving: null });
  });

  it("does not crossfade a single card with itself", () => {
    expect(advanceCycle({ current: 0, leaving: null }, 1)).toEqual({
      current: 0,
      leaving: null,
    });
  });
});

describe("the card styling", () => {
  const styles = readFileSync(
    new URL("../src/renderer/styles.css", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  function declarations(selector: string): string {
    const found: string[] = [];
    const rule = /([^{}]+)\{([^}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = rule.exec(styles)) !== null) {
      const selectors = (match[1] ?? "").split(",").map((one) => one.trim());
      if (selectors.includes(selector)) found.push(match[2] ?? "");
    }
    expect(found.length, `missing ${selector}`).toBeGreaterThan(0);
    return found.join("\n");
  }

  it("sits on the composer's own rail", () => {
    // The cards and the composer share one left and right edge.
    expect(declarations(".welcome-cards-block")).toContain(
      "max-width: var(--content-w)",
    );
  });

  it("carries no border, only depth", () => {
    const card = declarations(".welcome-card");
    expect(card).toContain("border: 0");
    expect(card).toContain("background: #0b0c0f");
  });

  it("styles the light theme through the class the app actually sets", () => {
    // applyTheme toggles theme-dark and nothing else, so a light-theme rule
    // written against theme-light never matched: the cards stayed #0b0c0f
    // slabs with #252528 titles on a white window, 1.3:1.
    expect(styles).not.toMatch(/\.theme-light\b/);
    const light = declarations("html:not(.theme-dark) .welcome-card");
    expect(light).toContain("background: rgba(0, 0, 0, 0.035)");
    expect(declarations("html:not(.theme-dark) .welcome-card.committed:disabled")).not.toContain("#101217");
  });

  it("colours the icon and the accented word from the card, per theme", () => {
    expect(declarations(".welcome-card-icon")).toContain("color: var(--welcome-accent)");
    expect(declarations("html:not(.theme-dark) .welcome-card-icon")).toContain(
      "color: var(--welcome-accent-light)",
    );
    expect(declarations(".welcome-cycle-accent")).toContain("color: var(--welcome-accent)");
    expect(declarations("html:not(.theme-dark) .welcome-cycle-accent")).toContain(
      "color: var(--welcome-accent-light)",
    );
  });

  /** Keyframes nest, so the flat rule reader cannot see inside them. */
  function keyframes(name: string): string {
    const start = styles.indexOf(`@keyframes ${name}`);
    expect(start, `missing @keyframes ${name}`).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = styles.indexOf("{", start); i < styles.length; i += 1) {
      if (styles[i] === "{") depth += 1;
      else if (styles[i] === "}") {
        depth -= 1;
        if (depth === 0) return styles.slice(start, i + 1);
      }
    }
    return "";
  }

  it("arrives from below and leaves through the top", () => {
    expect(keyframes("welcome-cycle-in")).toContain("translateY(0.5em)");
    expect(keyframes("welcome-cycle-out")).toContain("translateY(-0.5em)");
    // The cards rise rather than fade in place.
    expect(keyframes("welcome-card-rise")).toContain("translateY(14px)");
  });

  it("drops the travel under reduced motion", () => {
    expect(styles).toContain("prefers-reduced-motion");
    expect(declarations(".welcome-cycle-line.leaving")).toBeTruthy();
  });
});
