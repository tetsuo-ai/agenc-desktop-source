import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import {
  RESPONSE_DETAIL_LEVELS,
  responseDetailLevel,
  verbosityForLevel,
  type ResponseDetailLevel,
  type SessionVerbosity,
} from "../../../shared/responseDetail.js";

/** One, two or three lines: Concise, Balanced, Detailed. */
const ICON_LINES: Readonly<Record<ResponseDetailLevel, string>> = {
  concise: "M4 8h8",
  balanced: "M4 6h8M4 10h6",
  detailed: "M4 4h8M4 8h7M4 12h5",
};

export function ResponseDetailIcon({ level }: { readonly level: ResponseDetailLevel }): ReactNode {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-level={level}>
      <path d={ICON_LINES[level]} />
    </svg>
  );
}

/**
 * Response detail, beside the model selector: an oval holding the chosen
 * level and a circle. Opening expands it to the left into three segments;
 * choosing one closes it again. It sets response length only.
 */
export function ResponseDetailSelector({ value, onChange, disabledReason }: {
  readonly value: SessionVerbosity;
  readonly onChange: (value: SessionVerbosity) => void;
  /** Present when Core cannot apply the setting: shown, never operable. */
  readonly disabledReason?: string;
}): ReactNode {
  const disabled = disabledReason !== undefined;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const revealId = useId();
  const hintId = useId();
  // Without Core support the conversation inherits, which is Balanced.
  const level = disabled ? "balanced" : responseDetailLevel(value);
  const index = Math.max(0, RESPONSE_DETAIL_LEVELS.findIndex(entry => entry.level === level));
  const label = RESPONSE_DETAIL_LEVELS[index]?.label ?? "Balanced";

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      groupRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    }
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    // Escape with focus elsewhere still closes it, and leaves that key to others.
    const escape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const expand = (event: MouseEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    // A keyboard press (detail 0) lands on the chosen level; a click keeps
    // focus on the circle, as the approved prototype does.
    focusOnOpen.current = event.detail === 0;
    if (!focusOnOpen.current) triggerRef.current?.focus();
    setOpen(true);
  };

  const toggle = (event: MouseEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    if (open) { setOpen(false); return; }
    expand(event);
  };

  const choose = (next: ResponseDetailLevel, close: boolean): void => {
    const picked = verbosityForLevel(next, value);
    if (picked !== value) onChange(picked);
    if (close) {
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (!open || !groupRef.current?.contains(event.target as Node)) return;
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0 && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const count = RESPONSE_DETAIL_LEVELS.length;
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : (index + step + count) % count;
    const next = RESPONSE_DETAIL_LEVELS[nextIndex];
    if (next === undefined) return;
    // Radio semantics: arrows move the selection and stay open.
    choose(next.level, false);
    groupRef.current.querySelectorAll<HTMLButtonElement>("[role=radio]")[nextIndex]?.focus();
  };

  return (
    <div
      ref={rootRef}
      className={`response-detail${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`}
      title={disabledReason}
      onKeyDown={onKeyDown}
      onBlur={event => {
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="response-detail-label"
        inert={open}
        aria-label={`Change response detail: ${label}`}
        aria-disabled={disabled || undefined}
        aria-describedby={disabled ? hintId : undefined}
        onClick={expand}
      >
        {label}
      </button>
      <div id={revealId} className="response-detail-reveal" inert={!open}>
        <div
          ref={groupRef}
          className="response-detail-segments"
          role="radiogroup"
          aria-label="Response detail"
          style={{ "--response-detail-index": index } as CSSProperties}
        >
          {RESPONSE_DETAIL_LEVELS.map((entry, position) => (
            <button
              key={entry.level}
              type="button"
              role="radio"
              aria-checked={position === index}
              tabIndex={position === index ? 0 : -1}
              onClick={() => choose(entry.level, true)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>
      <button
        ref={triggerRef}
        type="button"
        className="response-detail-trigger"
        aria-label={`Response detail: ${label}`}
        aria-expanded={open}
        aria-controls={revealId}
        aria-disabled={disabled || undefined}
        aria-describedby={disabled ? hintId : undefined}
        title={disabled ? undefined : `Response detail: ${label}`}
        onClick={toggle}
      >
        <ResponseDetailIcon level={level} />
      </button>
      {disabled && <span id={hintId} className="visually-hidden">{disabledReason}</span>}
    </div>
  );
}
