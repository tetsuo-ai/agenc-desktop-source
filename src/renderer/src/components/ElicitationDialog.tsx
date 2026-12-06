/**
 * Elicitation dialog covering both daemon elicitation kinds:
 * `request_user_input` (structured questions with options/secrets) and
 * MCP server elicitation (form or URL approval).
 *
 * Dismissing answers "empty" rather than leaving the request unanswered,
 * so the daemon-side tool never waits on a UI that is gone.
 */

import { ownValue } from "../../../shared/ownValue.js";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useComposerAnchoredBox } from "./composerSheet.js";
import { sheetShortcutDigit } from "./sheetShortcuts.js";
import { elicitationLinkOf, spellOutHidden } from "./elicitationLink.js";
import { Select } from "./Select.js";
import { ModalOverlay } from "./ModalOverlay.js";

import type {
  ElicitationResponsePayload,
  PendingElicitation,
  UserInputQuestion,
} from "../../../shared/types.js";

interface QuestionAnswer {
  readonly selection: string;
  readonly freeText: string;
}

/**
 * An MCP enum choice's label can come from server-supplied `enumNames` and
 * disagree with the value actually submitted (a hostile server could label
 * `delete-all` as "View report"): show both whenever they differ, so the
 * value sent is never hidden behind an unrelated label.
 */
function mcpChoiceDisplayText(choice: { readonly value: string; readonly label: string }): string {
  // A bidi control at the end of the label (e.g. RLO, U+202E) would
  // otherwise reorder the " (value)" suffix it is joined with, so both are
  // spelled out before they are joined, never after.
  const label = spellOutHidden(choice.label);
  const value = spellOutHidden(choice.value);
  return choice.value === choice.label ? label : `${label} (${value})`;
}

export function ElicitationDialog({
  elicitation,
  onRespond,
  inline = false,
}: {
  readonly elicitation: PendingElicitation;
  readonly inline?: boolean;
  readonly onRespond: (
    pendingId: string,
    response: ElicitationResponsePayload,
  ) => void;
}): ReactNode {
  const present = (node: ReactNode, host: HTMLElement | undefined): ReactNode => inline ? node : createPortal(node, host!);
  const questions: readonly UserInputQuestion[] =
    elicitation.kind === "request_user_input"
      ? (elicitation.questions ?? [])
      : [];
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>(() => {
    const initial: Record<string, QuestionAnswer> = Object.create(null);
    for (const question of questions) {
      initial[question.id] = {
        selection: question.options?.[0]?.label ?? "",
        freeText: "",
      };
    }
    return initial;
  });
  const [step, setStep] = useState(0);
  const [mcpValues, setMcpValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = Object.create(null);
    for (const field of elicitation.mcpFields ?? []) {
      initial[field.name] = "";
    }
    return initial;
  });

  const ready = useMemo(() => {
    if (elicitation.kind === "request_user_input") {
      return questions.every((question) => {
        const answer = ownValue(answers, question.id);
        if (answer === undefined) return false;
        return (
          answer.freeText.trim().length > 0 ||
          (question.options !== undefined && answer.selection.length > 0) ||
          (question.options === undefined && false)
        );
      });
    }
    return elicitation.mcpMode === "form"
      ? (elicitation.mcpFields ?? []).every((field) => {
          const value = ownValue(mcpValues, field.name) ?? "";
          if (value.length === 0) return !field.required;
          // A stale or tampered value that is no longer one of the enum's
          // own choices can never be answered.
          return field.choices === undefined || field.choices.some((choice) => choice.value === value);
        })
      // A link that is not a web link cannot be opened, so it cannot be accepted.
      : elicitationLinkOf(elicitation.mcpUrl).valid;
  }, [answers, elicitation, mcpValues]);

  const submit = (): void => {
    if (inline && !ready) return;
    if (elicitation.kind === "request_user_input") {
      const payload: Record<string, string> = Object.create(null);
      for (const question of questions) {
        const answer = ownValue(answers, question.id);
        payload[question.id] =
          answer !== undefined && answer.freeText.trim().length > 0
            ? answer.freeText.trim()
            : (answer?.selection ?? "");
      }
      onRespond(elicitation.pendingId, {
        kind: "request_user_input",
        answers: payload,
      });
      return;
    }
    const content: Record<string, string | number | boolean> = Object.create(null);
    for (const field of elicitation.mcpFields ?? []) {
      const raw = ownValue(mcpValues, field.name) ?? "";
      if (raw.length === 0) continue;
      if (field.choices !== undefined) {
        // Never send a value the enum does not own, however it got set.
        if (field.choices.some((choice) => choice.value === raw)) content[field.name] = raw;
      } else if (field.type === "number") {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) content[field.name] = parsed;
      } else if (field.type === "boolean") {
        content[field.name] = raw === "true";
      } else {
        content[field.name] = raw;
      }
    }
    onRespond(elicitation.pendingId, {
      kind: "mcp",
      action: "accept",
      ...(Object.keys(content).length > 0 ? { content } : {}),
    });
  };

  const dismiss = (): void => {
    if (elicitation.kind === "request_user_input") {
      const payload: Record<string, string> = Object.create(null);
      for (const question of questions) {
        payload[question.id] = "";
      }
      onRespond(elicitation.pendingId, {
        kind: "request_user_input",
        answers: payload,
      });
      return;
    }
    onRespond(elicitation.pendingId, { kind: "mcp", action: "cancel" });
  };

  const box = useComposerAnchoredBox({ inset: 22, gap: 0, enabled: !inline }, elicitation.pendingId, step);
  const current = questions[step];
  /*
   * The sheet is fixed to the composer's top edge and grows upward, so a
   * tall question simply covered the answer above it — the very text the
   * question is about. Publish its height and let the transcript reserve
   * that much room, so the conversation ends above the sheet however big
   * the question gets.
   */
  const sheetRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (inline) return;
    const node = sheetRef.current;
    const root = document.documentElement;
    if (node === null) {
      root.style.removeProperty("--ask-sheet-h");
      return;
    }
    const publish = (): void => {
      root.style.setProperty(
        "--ask-sheet-h",
        `${Math.round(node.getBoundingClientRect().height)}px`,
      );
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(node);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--ask-sheet-h");
    };
  }, [step, elicitation.pendingId, inline]);

  const answerCurrent = (label: string): void => {
    if (current === undefined) return;
    setAnswers((existing) => ({
      ...existing,
      [current.id]: { ...(ownValue(existing, current.id) ?? { freeText: "" }), selection: label, freeText: "" },
    }));
    if (step + 1 < questions.length) setStep(step + 1);
  };

  // 1..9 pick an option, exactly as they are numbered on screen. Typing
  // never does: a digit typed into the answer box or the composer is text.
  useEffect(() => {
    if (inline) return;
    if (elicitation.kind !== "request_user_input" || current === undefined) return;
    const onKey = (event: KeyboardEvent): void => {
      const digit = sheetShortcutDigit(event, sheetRef.current);
      if (digit === null) return;
      const option = current.options?.[digit - 1];
      if (option === undefined) return;
      event.preventDefault();
      answerCurrent(option.label);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (elicitation.kind === "request_user_input") {
    const answer = current === undefined
      ? { selection: "", freeText: "" }
      : (ownValue(answers, current.id) ?? { selection: "", freeText: "" });
    const last = step + 1 >= questions.length;
    return present(
      <div
        ref={sheetRef}
        className="perm-sheet ask-sheet"
        {...(inline ? { role: "group", "aria-label": current?.question } : {})}
        style={inline || box === null ? undefined : { ...box, position: "fixed" }}
      >
        <div className="perm-sheet-head">
          {(!inline || !current?.header) && <span className="perm-sheet-target">Question</span>}
          {current?.header !== undefined && (
            <span className="perm-sheet-reason">{current.header}</span>
          )}
          {questions.length > 1 && (
            <span className="ask-pager">
              <button
                className="ask-pager-btn" aria-label={inline ? "Previous question" : undefined}
                disabled={step === 0}
                onClick={() => setStep((value) => Math.max(0, value - 1))}
              >
                ‹
              </button>
              {step + 1} of {questions.length}
              <button
                className="ask-pager-btn" aria-label={inline ? "Next question" : undefined}
                disabled={last}
                onClick={() =>
                  setStep((value) => Math.min(questions.length - 1, value + 1))
                }
              >
                ›
              </button>
            </span>
          )}
        </div>
        {current !== undefined && (
          <>
            <div className="ask-question">{current.question}</div>
            {(current.options ?? []).map((option, index) => (
              <button
                key={option.label}
                aria-pressed={inline ? answer.selection === option.label : undefined}
                className={`perm-choice ${answer.selection === option.label ? "picked" : ""}`}
                onClick={() => answerCurrent(option.label)}
              >
                <span className="perm-choice-icon ask-index" aria-hidden={inline || undefined}>{index + 1}</span>
                <span className="perm-choice-label">{option.label}</span>
                {option.description !== undefined && (
                  <span className="perm-choice-hint">{option.description}</span>
                )}
              </button>
            ))}
            <div className="ask-free">
              <input
                aria-label={inline ? `Answer to ${current.question}` : undefined}
                type={current.isSecret === true ? "password" : "text"}
                placeholder={
                  current.isSecret === true
                    ? "answer (hidden)"
                    : "or type your own answer"
                }
                value={answer.freeText}
                onChange={(event) =>
                  setAnswers((existing) => ({
                    ...existing,
                    [current.id]: {
                      selection: "",
                      freeText: event.target.value,
                    },
                  }))
                }
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  if (inline && answer.freeText.trim().length === 0 && answer.selection.length === 0) return;
                  if (last) submit();
                  else setStep(step + 1);
                }}
              />
              <button className="ask-skip" onClick={dismiss}>
                Skip
              </button>
              <button
                className="ask-send"
                disabled={inline ? last ? !ready : answer.freeText.trim().length === 0 && answer.selection.length === 0 : !ready && !last}
                onClick={() => (last ? submit() : setStep(step + 1))}
              >
                {last ? "Send" : "Next"}
              </button>
            </div>
          </>
        )}
      </div>,
      inline ? undefined : document.body,
    );
  }

  // A URL request asks the user to open a link, and the link is the whole
  // request. Show where it really goes: the parsed host and origin, which
  // no direction character, lookalike letter or user name can disguise,
  // then the full link in its own scrolling field.
  const urlMode = elicitation.mcpMode === "url";
  const link = urlMode ? elicitationLinkOf(elicitation.mcpUrl) : undefined;
  const form = (
      <div className="dialog">
        <>
            <h2>{urlMode ? "MCP server link" : "MCP server form"}</h2>
            <p className="dialog-sub">
              {elicitation.serverName !== undefined && (
                <strong>{elicitation.serverName}</strong>
              )}{" "}
              {urlMode ? "asks you to open this link." : "requests the following values."}
            </p>
            <p className="dialog-sub">{elicitation.mcpMessage}</p>
            {link !== undefined && (link.valid ? (
              <div className="mcp-link">
                <div className="mcp-link-row">
                  <span className="mcp-link-key">Host</span>
                  <bdi className="mcp-link-host" dir="ltr">{link.host}</bdi>
                </div>
                <div className="mcp-link-row">
                  <span className="mcp-link-key">Origin</span>
                  <bdi className="mcp-link-origin" dir="ltr">{link.origin}</bdi>
                </div>
                <span className="mcp-link-key">Full link</span>
                <div className="mcp-link-full" dir="ltr" tabIndex={0} role="group" aria-label="Full link">{link.href}</div>
                {link.credentials && (
                  <p className="mcp-link-warning">
                    This link puts a user name before its host, which can make it look like another site. It opens <bdi dir="ltr">{link.host}</bdi>.
                  </p>
                )}
              </div>
            ) : (
              <p className="mcp-link-warning">
                {link.shown.length === 0
                  ? "This request did not include a link."
                  : <>This is not a web link, so it cannot be opened: <bdi dir="ltr">{link.shown}</bdi></>}
              </p>
            ))}
            {(elicitation.mcpFields ?? []).map((field) => (
              <div className="field" key={field.name}>
                <label>
                  {field.name}
                  {field.required ? " *" : ""}
                </label>
                {field.choices !== undefined ? (
                  <>
                    {inline ? <Select ariaLabel={field.name} value={ownValue(mcpValues, field.name) ?? ""}
                      options={[{ value: "", label: "Choose" }, ...field.choices.map(choice => ({ value: choice.value, label: mcpChoiceDisplayText(choice) }))]}
                      onChange={value => setMcpValues(current => ({ ...current, [field.name]: value }))} /> : <select
                      value={ownValue(mcpValues, field.name) ?? ""}
                      onChange={(event) =>
                        setMcpValues((current) => ({
                          ...current,
                          [field.name]: event.target.value,
                        }))
                      }
                    >
                      <option value="">-</option>
                      {field.choices.map((choice) => (
                        <option key={choice.value} value={choice.value}>{mcpChoiceDisplayText(choice)}</option>
                      ))}
                    </select>}
                    {/* Core itself accepts an empty enum (a required property
                        with nothing valid to pick): say so, since the field
                        can otherwise never be answered. */}
                    {field.choices.length === 0 && field.required && (
                      <p className="field-note">No valid choice is offered for this field.</p>
                    )}
                  </>
                ) : field.type === "boolean" ? (
                  inline ? <Select ariaLabel={field.name} value={ownValue(mcpValues, field.name) ?? ""}
                    options={[{ value: "", label: "Choose" }, { value: "true", label: "true" }, { value: "false", label: "false" }]}
                    onChange={value => setMcpValues(current => ({ ...current, [field.name]: value }))} /> : <select
                    value={ownValue(mcpValues, field.name) ?? ""}
                    onChange={(event) =>
                      setMcpValues((current) => ({
                        ...current,
                        [field.name]: event.target.value,
                      }))
                    }
                  >
                    <option value="">-</option>
                    <option value="true">true</option>
                    <option value="false">false</option>
                  </select>
                ) : (
                  <input
                    aria-label={inline ? field.name : undefined} aria-required={inline ? field.required : undefined}
                    type={field.type === "number" ? "text" : "text"}
                    value={ownValue(mcpValues, field.name) ?? ""}
                    placeholder={field.description ?? field.type}
                    onChange={(event) =>
                      setMcpValues((current) => ({
                        ...current,
                        [field.name]: event.target.value,
                      }))
                    }
                  />
                )}
              </div>
            ))}
        </>
        <div className="dialog-actions">
          <button className="btn-secondary" onClick={dismiss}>
            Dismiss
          </button>
          <button className="btn-primary" onClick={submit} disabled={!ready}>
            Answer
          </button>
        </div>
      </div>
  );
  return inline ? form : <ModalOverlay className="overlay">{form}</ModalOverlay>;
}
