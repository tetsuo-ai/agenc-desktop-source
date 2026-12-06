/**
 * The two ways to get a model, shown once on the first load after setup.
 *
 * Data and timing live here, apart from the component, so the cycle can be
 * tested without a DOM: the line under the cards walks the same list the cards
 * are built from, which is what keeps a card and its description from drifting.
 */

export type WelcomeCardId = "local" | "key";

export interface WelcomeCard {
  readonly id: WelcomeCardId;
  readonly title: string;
  /** The line inside the card. Short. */
  readonly note: string;
  /**
   * The cycling line, six to eight words in the tagline's voice.
   *
   * It ends on the word that is the point of the card, because that last word
   * is the only one that takes the accent. A line ending in "for" or "needed"
   * highlights a preposition.
   */
  readonly description: string;
  /** The card's own colour, carried by its icon and by its description. */
  readonly accent: string;
  /**
   * The same hue for the light theme. The dark-theme accents are bright on
   * purpose and read at 1.4 to 2.1:1 on a light card, so the light theme
   * carries darker ones that keep 4.5:1 for the accented word.
   */
  readonly lightAccent: string;
}

export const WELCOME_CARDS: readonly WelcomeCard[] = [
  {
    id: "local",
    // Plain words for what the card does. "Best" was a claim the flow cannot
    // back, since it offers three models to choose from; "no account, no
    // cloud, just your hardware" was a slogan: the model is a download from
    // ollama.com. The pick itself is made on this computer by llm-checker.
    title: "Local model",
    note: "hardware matched",
    description: "download a model that fits this computer",
    accent: "#35E05B",
    lightAccent: "#1E7E36",
  },
  {
    id: "key",
    title: "Your own API key",
    note: "bring your provider",
    description: "already paying a provider? bring your key",
    accent: "#8AA8FF",
    lightAccent: "#3B5BDB",
  },
];

/**
 * The line, split so only its last word carries colour.
 *
 * Colouring the whole sentence made three different coloured sentences take
 * turns in the largest text on the screen, which is a lot of shouting for a
 * line that is only describing a card. White sentence, one accented word.
 */
export function splitAccent(description: string): {
  readonly head: string;
  readonly tail: string;
} {
  const cut = description.lastIndexOf(" ");
  return cut < 0
    ? { head: "", tail: description }
    : { head: description.slice(0, cut + 1), tail: description.slice(cut + 1) };
}

/** How long each description holds before the next one takes over. */
export const WELCOME_CYCLE_MS = 3600;

/** How long a description takes to arrive, and the outgoing one to leave. */
export const WELCOME_CYCLE_FADE_MS = 420;

/** Each card rises this long after the one before it. */
export const WELCOME_CARD_STAGGER_MS = 90;

/**
 * Which description is showing after `ticks` turns of the cycle.
 *
 * Kept as arithmetic rather than a mutable index so the caller can be a plain
 * interval that only ever counts up, and so the wrap is testable.
 */
export function cycleIndexAt(ticks: number, count: number): number {
  if (count <= 0) return 0;
  const wrapped = ticks % count;
  return wrapped < 0 ? wrapped + count : wrapped;
}

/**
 * The two-node crossfade state: what is arriving, and what is still leaving.
 *
 * Both are rendered at once for one fade, the outgoing one moving up and out
 * while the incoming one rises into its place. Holding the outgoing index here
 * rather than in the DOM means the component never has to read layout back.
 */
export interface CycleFrame {
  readonly current: number;
  readonly leaving: number | null;
}

export function advanceCycle(frame: CycleFrame, count: number): CycleFrame {
  const next = cycleIndexAt(frame.current + 1, count);
  return next === frame.current
    ? { current: frame.current, leaving: null }
    : { current: next, leaving: frame.current };
}

/** Drop the outgoing node once its fade has run. */
export function settleCycle(frame: CycleFrame): CycleFrame {
  return frame.leaving === null ? frame : { current: frame.current, leaving: null };
}
