/**
 * The small rows of icon buttons a turn carries. Under the person's
 * message: copy, save as prompt and, where the turn has a checkpoint,
 * restore. Under the answer: copy, the time the turn ended and its
 * usage. The chat look styles them in look/turn.css; the classic look
 * draws the person's row too, styled in styles.css.
 */
import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { requestPromptDraft } from "../../savedPrompts.js";

function CopyGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function CheckGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Copies the words; the glyph turns into a check for a moment. */
export function CopyAction({ text, label }: { readonly text: string; readonly label: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={`tl-action${copied ? " copied" : ""}`}
      title={label}
      aria-label={label}
      onClick={() => {
        // Feedback first: Electron's clipboard does not quietly refuse.
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1200);
        void window.agenc.clipboardWrite(text).catch(() => {});
      }}
    >
      {copied ? <CheckGlyph /> : <CopyGlyph />}
    </button>
  );
}

function BookmarkGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M4.5 2.5h7v11l-3.5-2.6L4.5 13.5z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

/** Opens Settings > Prompts on this message as a new, unsaved prompt. */
export function SavePromptAction({ text }: { readonly text: string }): ReactNode {
  return (
    <button
      type="button"
      className="tl-action"
      title="Save as prompt"
      aria-label="Save as prompt"
      onClick={() => requestPromptDraft(text)}
    >
      <BookmarkGlyph />
    </button>
  );
}

/** Under the person's message, on hover or keyboard focus: copy, save as prompt, then restore. */
export function PersonActions({ text, restore }: { readonly text: string; readonly restore?: ReactNode }): ReactNode {
  if (text.length === 0 && !restore) return null;
  return (
    <div className="tl-person-actions">
      {text.length > 0 && <CopyAction text={text} label="Copy" />}
      {text.length > 0 && <SavePromptAction text={text} />}
      {restore}
    </div>
  );
}

type PeekMark = "data-hover" | "data-focus";

/**
 * The row of the answer under the pointer, or holding keyboard focus: the
 * first row after the hovered part of the chat, before the next message.
 * Only this chat's own parts count, not an earlier chat's segment inside it.
 */
export function answerRowFor(scroller: Element, target: EventTarget | null): Element | null {
  if (!(target instanceof Element) || target.closest(".transcript") !== scroller) return null;
  const inner = target.closest(".transcript-inner");
  if (inner === null) return null;
  let part: Element | null = target;
  while (part !== null && part.parentElement !== inner) part = part.parentElement;
  for (let next = part; next !== null; next = next.nextElementSibling) {
    if (next.classList.contains("tl-answer-actions")) return next;
    if (next.classList.contains("msg-user-wrap") || next.classList.contains("msg-done")) return null;
  }
  return null;
}

/**
 * Marks the row of the answer under the pointer (`data-hover`) and the one
 * holding focus (`data-focus`), so an older answer's row shows while it is
 * read. One listener on the scroller: a CSS sibling match over the whole chat
 * cost a full style pass on every hover change.
 */
export function useAnswerRowPeek(scroller: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const root = scroller.current;
    if (!enabled || root === null) return undefined;
    const marked: Record<PeekMark, Element | null> = { "data-hover": null, "data-focus": null };
    const mark = (name: PeekMark, row: Element | null): void => {
      if (marked[name] === row) return;
      marked[name]?.removeAttribute(name);
      row?.setAttribute(name, "");
      marked[name] = row;
    };
    const over = (event: PointerEvent): void => mark("data-hover", answerRowFor(root, event.target));
    const leave = (): void => mark("data-hover", null);
    const focusIn = (event: FocusEvent): void => mark("data-focus", answerRowFor(root, event.target));
    const focusOut = (event: FocusEvent): void => {
      if (!(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget)) mark("data-focus", null);
    };
    root.addEventListener("pointerover", over);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("focusin", focusIn);
    root.addEventListener("focusout", focusOut);
    return () => {
      root.removeEventListener("pointerover", over);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("focusin", focusIn);
      root.removeEventListener("focusout", focusOut);
      mark("data-hover", null);
      mark("data-focus", null);
    };
  }, [scroller, enabled]);
}

/**
 * Under an answer: copy only (product decision, 2026-11-18: the fold line above the answer already says how long it
 * worked). The newest answer keeps the row in view; older ones show it on hover or focus.
 */
export const AnswerActions = memo(function AnswerActions({ copy, latest }: {
  readonly copy: string;
  readonly latest: boolean;
}): ReactNode {
  if (copy.length === 0) return null;
  return (
    <div className={`msg-done tl-answer-actions${latest ? " latest" : ""}`}>
      <CopyAction text={copy} label="Copy" />
    </div>
  );
});
