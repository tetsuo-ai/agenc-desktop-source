/**
 * The ways to get a model, offered once on the first load after setup.
 *
 * The cards rise in one after another, and a single line walks them,
 * arriving from below in that card's own colour and leaving upward. The walk
 * stops as soon as the user commits to one, because a line that keeps
 * advertising the other card after a choice is made is just noise.
 *
 * That line is exported rather than rendered here. On this screen it stands in
 * for the tagline above the cards, so it is the caller that decides where it
 * goes: the two are the same slot, and showing both said one thing about the
 * product and a different thing about the choice directly underneath it.
 */

import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import {
  WELCOME_CARDS,
  WELCOME_CARD_STAGGER_MS,
  WELCOME_CYCLE_FADE_MS,
  WELCOME_CYCLE_MS,
  advanceCycle,
  settleCycle,
  splitAccent,
  type CycleFrame,
  type WelcomeCard,
  type WelcomeCardId,
} from "../welcomeCards.js";
import { LocalModelIcon, ApiKeyIcon } from "./WelcomeCardIcons.js";

const ICONS: Record<WelcomeCardId, () => ReactNode> = {
  local: LocalModelIcon,
  key: ApiKeyIcon,
};

/**
 * A card's colours as custom properties, so the stylesheet can pick the one
 * for the current theme. An inline colour could not: the theme is a class on
 * <html>, and an inline style beats every rule that could look at it.
 */
function accentVars(card: WelcomeCard): CSSProperties {
  return {
    "--welcome-accent": card.accent,
    "--welcome-accent-light": card.lightAccent,
  } as CSSProperties;
}

/** The id of the hidden element that describes a card to assistive tech. */
function descriptionId(id: WelcomeCardId): string {
  return `welcome-card-description-${id}`;
}

/**
 * The cycling line, as two stacked nodes.
 *
 * Reduced motion and a hidden tab both stop the walk: the same guard the
 * tagline's word cycle uses, for the same reason. A background tab that keeps
 * firing a 3.6s interval is pure waste, and a user who asked for less motion
 * did not ask for a slower carousel.
 *
 * It is hidden from assistive tech. As a live region it announced a new line
 * every 3.6 seconds until a card was chosen, over whatever the user was
 * reading; each card now carries its own line as its description instead.
 */
export function CyclingDescription({ paused }: { readonly paused: boolean }): ReactNode {
  const [frame, setFrame] = useState<CycleFrame>({ current: 0, leaving: null });
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (paused) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = (): void => {
      clearInterval(timer);
      timer = undefined;
      if (reduced.matches || !isWindowVisible()) return;
      timer = setInterval(() => {
        setFrame((current) => advanceCycle(current, WELCOME_CARDS.length));
        clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(
          () => setFrame(settleCycle),
          WELCOME_CYCLE_FADE_MS,
        );
      }, WELCOME_CYCLE_MS);
    };
    sync();
    reduced.addEventListener("change", sync);
    const unsubscribeVisibility = onWindowVisibility(sync);
    return () => {
      clearInterval(timer);
      clearTimeout(settleTimer.current);
      reduced.removeEventListener("change", sync);
      unsubscribeVisibility();
    };
  }, [paused]);

  const showing = WELCOME_CARDS[frame.current];
  const leaving = frame.leaving === null ? null : WELCOME_CARDS[frame.leaving];
  if (showing === undefined) return null;

  return (
    <p className="welcome-cycle" aria-hidden="true">
      {leaving !== undefined && leaving !== null && (
        <span
          key={`out-${leaving.id}`}
          className="welcome-cycle-line leaving"
        >
          {splitAccent(leaving.description).head}
          <span className="welcome-cycle-accent" style={accentVars(leaving)}>
            {splitAccent(leaving.description).tail}
          </span>
        </span>
      )}
      <span key={`in-${showing.id}`} className="welcome-cycle-line">
        {splitAccent(showing.description).head}
        <span className="welcome-cycle-accent" style={accentVars(showing)}>
          {splitAccent(showing.description).tail}
        </span>
      </span>
    </p>
  );
}

export function WelcomeCards({
  onChoose,
  busyCard,
}: {
  readonly onChoose: (id: WelcomeCardId) => void;
  /** The card the user committed to, if any. Stops the walk and the pointer. */
  readonly busyCard?: WelcomeCardId | null;
}): ReactNode {
  const committed = busyCard ?? null;
  return (
    <div className="welcome-cards-block">
      <div className="welcome-cards" role="group" aria-label="Choose how to get a model">
        {WELCOME_CARDS.map((card, index) => {
          const Icon = ICONS[card.id];
          return (
            <button
              key={card.id}
              type="button"
              className={`welcome-card ${committed === card.id ? "committed" : ""}`}
              // Each card rises after the one before it.
              style={{
                ...accentVars(card),
                animationDelay: `${index * WELCOME_CARD_STAGGER_MS}ms`,
              }}
              aria-describedby={descriptionId(card.id)}
              disabled={committed !== null}
              onClick={() => onChoose(card.id)}
            >
              <span className="welcome-card-icon" aria-hidden="true">
                <Icon />
              </span>
              <span className="welcome-card-title">{card.title}</span>
              <span className="welcome-card-note">{card.note}</span>
            </button>
          );
        })}
      </div>
      {WELCOME_CARDS.map((card) => (
        <span key={card.id} id={descriptionId(card.id)} className="visually-hidden">
          {card.description}
        </span>
      ))}
    </div>
  );
}
