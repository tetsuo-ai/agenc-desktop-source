/**
 * Reasoning effort as its own control, beside the model chip rather than
 * buried inside its menu: changing how hard the model thinks is a daily
 * move and should not require re-picking the model.
 *
 * The label in the row opens a card above itself — Faster on the left,
 * Smarter on the right — carrying a slider whose progress takes the
 * level's colour, so the setting reads from the composer even while the
 * card is shut.
 */

import { ownValue } from "../../../shared/ownValue.js";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { EFFORT_LEVELS, effortLevelsFor, effortNoteFor } from "../effort.js";

/** The ramp, cool to hot. Kept beside the CSS ramp it mirrors. */
const EFFORT_COLORS: Readonly<Record<string, string>> = {
  none: "var(--text-tertiary, #7f8491)",
  minimal: "#8fb8d8",
  low: "#57b8ff",
  medium: "#3bb143",
  high: "var(--brand)",
  xhigh: "#ff6a3d",
  max: "#ff2f5e",
};

export function effortColor(value: string | null): string {
  if (value === null) return "var(--text-tertiary, #7f8491)";
  return ownValue(EFFORT_COLORS, value) ?? "var(--text-tertiary, #7f8491)";
}

/** Inset of the rail's ends inside the slider body, in px. */
const RAIL_INSET = 10;

export function EffortDial({
  model,
  value,
  onPick,
}: {
  readonly model: string | null;
  readonly value: string | null;
  readonly onPick: (value: string) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  // A model with no documented dial gets no control at all.
  const levels = effortLevelsFor(model);
  const index = levels.findIndex((level) => level.value === value);
  // A value this model does not offer (including unset) has no position on
  // the ladder. Show the lowest rung
  // rather than the top: claiming the most expensive setting is on when
  // nothing was chosen is the costlier lie.
  const activeIndex = index >= 0 ? index : 0;
  const active = levels[activeIndex];

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) === true) return;
      if (cardRef.current?.contains(target) === true) return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);

  if (levels.length === 0 || active === undefined) return null;

  const color = effortColor(active.value);
  const last = levels.length - 1;
  /** Where a level sits along the rail, as a CSS length. */
  const at = (position: number): string =>
    `calc(${RAIL_INSET}px + ${position / Math.max(1, last)} * (100% - ${RAIL_INSET * 2}px))`;

  const applyAt = (clientX: number): void => {
    const rect = sliderRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    const usable = rect.width - RAIL_INSET * 2;
    if (usable <= 0) return;
    const ratio = (clientX - rect.left - RAIL_INSET) / usable;
    const clamped = Math.min(1, Math.max(0, ratio));
    const next = levels[Math.round(clamped * last)];
    if (next !== undefined && next.value !== value) onPick(next.value);
  };

  const note = effortNoteFor(model);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`effort-dial${open ? " open" : ""}`}
        style={{ ["--effort-color" as string]: color }}
        title={`Reasoning effort: ${active.label}`}
        aria-label={`Reasoning effort: ${active.label}`}
        aria-expanded={open}
        onClick={() => {
          const rect = triggerRef.current?.getBoundingClientRect();
          if (rect !== undefined) {
            setAnchor({
              top: rect.top,
              right: window.innerWidth - rect.right,
            });
          }
          setOpen((current) => !current);
        }}
      >
        {active.short}
      </button>

      {open &&
        anchor !== null &&
        createPortal(
          <div
            ref={cardRef}
            className="effort-card"
            role="dialog"
            aria-label="Reasoning effort"
            style={{
              bottom: window.innerHeight - anchor.top + 10,
              right: anchor.right,
              ["--effort-color" as string]: color,
            }}
          >
            <div
              className="effort-card-head"
              title={
                note ??
                "How hard the model thinks before answering: faster costs less, smarter reasons longer."
              }
            >
              <h2>
                <span>Effort</span> <strong>{active.label}</strong>
              </h2>
            </div>

            <div className="effort-scale" aria-hidden="true">
              <span>Faster</span>
              <span>Smarter</span>
            </div>

            <div
              ref={sliderRef}
              className="effort-slider"
              role="slider"
              tabIndex={0}
              aria-label="Effort"
              aria-valuemin={0}
              aria-valuemax={last}
              aria-valuenow={activeIndex}
              aria-valuetext={active.label}
              onPointerDown={(event) => {
                event.preventDefault();
                draggingRef.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                applyAt(event.clientX);
              }}
              onPointerMove={(event) => {
                if (!draggingRef.current) return;
                applyAt(event.clientX);
              }}
              onPointerUp={(event) => {
                draggingRef.current = false;
                event.currentTarget.releasePointerCapture(event.pointerId);
              }}
              onKeyDown={(event) => {
                // Shortcuts with a modifier belong to the system or the window.
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                const step =
                  event.key === "ArrowRight" || event.key === "ArrowUp"
                    ? 1
                    : event.key === "ArrowLeft" || event.key === "ArrowDown"
                      ? -1
                      : 0;
                const target =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? last
                      : step === 0
                        ? null
                        : Math.min(last, Math.max(0, activeIndex + step));
                if (target === null) return;
                event.preventDefault();
                const next = levels[target];
                if (next !== undefined) onPick(next.value);
              }}
            >
              <span
                className="effort-progress"
                style={{
                  width: `calc(${activeIndex / Math.max(1, last)} * (100% - ${RAIL_INSET * 2}px))`,
                }}
              />
              {levels.map((level, position) => (
                <button
                  key={level.value}
                  type="button"
                  tabIndex={-1}
                  className={`effort-dot${position <= activeIndex ? " on" : ""}`}
                  style={{ left: at(position) }}
                  title={level.label}
                  aria-label={level.label}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPick(level.value);
                  }}
                />
              ))}
              <span
                className="effort-thumb"
                style={{ left: at(activeIndex) }}
                aria-hidden="true"
              />
            </div>

            {/* The rungs name themselves. Dots alone showed that levels
                existed but not WHICH — a model topping out at Max looked
                identical to one topping out at Extra high. */}
            <div className="effort-ticks" aria-hidden="true">
              {levels.map((level, position) => (
                <button
                  key={level.value}
                  type="button"
                  tabIndex={-1}
                  className={`effort-tick${position === activeIndex ? " on" : ""}`}
                  style={{ left: at(position) }}
                  onClick={() => onPick(level.value)}
                >
                  {level.short}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Levels the app knows about, for callers that need the full ladder. */
export { EFFORT_LEVELS };
