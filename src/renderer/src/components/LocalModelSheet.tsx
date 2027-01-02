/**
 * The three models this machine can run, and an explicit way to take none.
 *
 * Wears the app's existing question-sheet clothes (`perm-sheet ask-sheet`,
 * `perm-choice`) so it reads as the same kind of moment as any other question
 * the app asks, but it is raised locally: no daemon, no pending id, no model
 * waiting on the answer.
 */

import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { useComposerSheetBox } from "./composerSheet.js";
import type { LocalModelCandidate } from "../../../shared/localModels.js";

function detail(candidate: LocalModelCandidate): string {
  const parts: string[] = [];
  // First, because it decides what the model can be rather than how fast it
  // is. A model that cannot call a tool is a chat window: useful, but it will
  // not read a file or run a command, and that should not be a surprise
  // discovered after a four gigabyte download.
  if (candidate.toolCapable === false) parts.push("chat only, no tools");
  if (candidate.sizeGb !== null) parts.push(`${candidate.sizeGb.toFixed(1)} GB download`);
  if (candidate.tokensPerSecond !== null) {
    parts.push(`about ${Math.round(candidate.tokensPerSecond)} tokens per second here`);
  }
  if (candidate.quantization !== null) parts.push(candidate.quantization);
  return parts.join(" · ");
}

/**
 * Up, Down, Home and End move between the sheet's choices and stop at the
 * edges. They only move focus: choosing stays with Enter, Space and click.
 */
function moveBetweenChoices(event: ReactKeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "Home" && key !== "End") return;
  if (event.defaultPrevented || event.nativeEvent.isComposing) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button.perm-choice"));
  const at = choices.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const to = key === "Home" ? 0
    : key === "End" ? choices.length - 1
    : Math.max(0, Math.min(choices.length - 1, at + (key === "ArrowDown" ? 1 : -1)));
  choices[to]?.focus();
}

export function LocalModelSheet({
  candidates,
  onChoose,
}: {
  readonly candidates: readonly LocalModelCandidate[];
  /** Null is the explicit decline, and is a real answer, not a dismissal. */
  readonly onChoose: (candidate: LocalModelCandidate | null) => void;
}): ReactNode {
  const first = useRef<HTMLButtonElement>(null);
  // Rises off the composer, the way every other question in this app does.
  // Without this the sheet lands wherever the layout puts it, which is the
  // right-hand rail, and it stops reading as a question about the input.
  const box = useComposerSheetBox(candidates.length);

  useEffect(() => {
    first.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onChoose(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onChoose]);

  return (
    <div
      className="perm-sheet ask-sheet local-model-sheet"
      style={box === null ? undefined : { ...box, position: "fixed" }}
      role="dialog"
      aria-modal="true"
      aria-label="Choose a local model"
      onKeyDown={moveBetweenChoices}
    >
      <div className="perm-sheet-head">
        <span className="perm-sheet-target">
          Which one should this machine run?
        </span>
      </div>
      {candidates.map((candidate, index) => (
        <button
          key={candidate.tag}
          ref={index === 0 ? first : undefined}
          className="perm-choice"
          type="button"
          onClick={() => onChoose(candidate)}
        >
          <span className="perm-choice-icon ask-index">{index + 1}</span>
          <span className="perm-choice-label">{candidate.label}</span>
          <span className="perm-choice-hint">{detail(candidate)}</span>
        </button>
      ))}
      {/* Its own modifier, not `ask-skip`: that class is a 30px chip button
          with its own height, padding, radius and 0.6 opacity, and wearing it
          made this row a different shape from the three above it. */}
      <button
        ref={candidates.length === 0 ? first : undefined}
        className="perm-choice local-model-decline"
        type="button"
        onClick={() => onChoose(null)}
      >
        <span className="perm-choice-icon ask-index">-</span>
        <span className="perm-choice-label">None of these</span>
        {/* Not "set one up later in Settings": Settings lists models already
            in Ollama and cannot download one. Retry setup is the way back. */}
        <span className="perm-choice-hint">
          Nothing is downloaded.
        </span>
      </button>
    </div>
  );
}
