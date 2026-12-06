/**
 * What to install when the machine has no runtime, and an explicit way out.
 *
 * The same sheet as the model picker, deliberately: this is the second half of
 * one question the user already started answering, and a different-looking
 * dialog would read as a different kind of moment.
 */

import { useEffect, useRef, type ReactNode } from "react";

import { useComposerSheetBox } from "./composerSheet.js";
import type { RuntimeInstallOption } from "../../../shared/localModels.js";

export function RuntimeSheet({
  options,
  modelLabel,
  onChoose,
}: {
  readonly options: readonly RuntimeInstallOption[];
  /** The model already picked, so the question says what it is for. */
  readonly modelLabel: string;
  /** Null is the explicit decline, and is a real answer, not a dismissal. */
  readonly onChoose: (option: RuntimeInstallOption | null) => void;
}): ReactNode {
  const first = useRef<HTMLButtonElement>(null);
  const box = useComposerSheetBox(options.length);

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
      aria-label="Choose a local model runtime"
    >
      <div className="perm-sheet-head">
        <span className="perm-sheet-target">
          {`Nothing here can run ${modelLabel} yet. Install one?`}
        </span>
      </div>
      {options.map((option, index) => (
        <button
          key={option.kind}
          ref={index === 0 ? first : undefined}
          className="perm-choice"
          type="button"
          onClick={() => onChoose(option)}
        >
          <span className="perm-choice-icon ask-index">{index + 1}</span>
          <span className="perm-choice-label">{option.label}</span>
          <span className="perm-choice-hint">{option.note}</span>
        </button>
      ))}
      <button
        className="perm-choice local-model-decline"
        type="button"
        onClick={() => onChoose(null)}
      >
        <span className="perm-choice-icon ask-index">-</span>
        <span className="perm-choice-label">Not now</span>
        <span className="perm-choice-hint">
          Nothing is installed.
        </span>
      </button>
    </div>
  );
}
