/**
 * Tool-permission decision, as a sheet rising off the composer rather than
 * a modal in the middle of the window: the decision belongs to the message
 * you are in, and the transcript stays readable behind it.
 *
 * The daemon blocks the turn until the SDK callback resolves, so every path
 * here must answer; deny is the safe default, matching the SDK's own
 * unattended behavior.
 */

import { isOutsideChatId } from "../../../shared/outsideAgents.js";
import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { approvalPath } from "./approvalPath.js";
import { Markdown } from "./Markdown.js";
import { summarizeToolInput } from "../deniedAction.js";

import { useComposerAnchoredBox } from "./composerSheet.js";
import { planApprovalOf, planFileName, planPreview } from "./planApproval.js";
import { sheetShortcutDigit } from "./sheetShortcuts.js";
import "./permission-request.css";
import "./plan-approval.css";

import type {
  PendingPermission,
  PermissionDecisionPayload,
} from "../../../shared/types.js";
import { subAgentRequestTitle } from "../../../shared/subAgentApproval.js";
import { isDefaultPermissionReason, toolDisplayName, withPlainToolName } from "../../../shared/toolNames.js";
import { coreSessionChoice, coreSessionGrant } from "../coreSessionGrant.js";

export function describeInput(input: unknown): string | null {
  if (input === undefined) return null;
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/**
 * Line count the way an editor states it: `\r\n` and a lone `\r` each end a
 * line exactly like `\n` does, and a trailing line break is not its own
 * extra line.
 */
function lineCountOf(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n|\r/g, "\n");
  const lines = normalized.split("\n").length;
  return normalized.endsWith("\n") ? lines - 1 : lines;
}

/**
 * Plainly say what a Write or Edit would do to the existing file, always
 * visible (never only inside the collapsed Details): an overwrite must not
 * be approvable without this on screen. Core attaches the preview to every
 * Write request, so a Write without a valid one (the decoder dropped a
 * malformed preview) still warns rather than reading as safe by omission.
 * Edit-style tools never carry one: their input already shows the change.
 */
function fileWriteStatus(
  toolName: string | undefined,
  preview: PendingPermission["fileWritePreview"],
  inline: boolean,
): string | null {
  if (preview === undefined) {
    return toolName === "Write"
      ? "The current file could not be checked. Approving may overwrite it."
      : null;
  }
  if (preview.kind === "present") return "Replaces existing file";
  if (preview.kind === "missing") return inline ? "New file" : "Creates a new file; nothing is overwritten.";
  if (preview.kind === "unavailable") return `Could not read the current file: ${preview.reason}`;
  const lines = lineCountOf(preview.content);
  return `Overwrites an existing file (${lines} ${lines === 1 ? "line" : "lines"}).`;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

interface Choice {
  readonly label: string;
  /** The words on the inline (timeline) card, when they differ from the sheet's. */
  readonly inlineLabel?: string;
  readonly hint: string;
  readonly shortcut: number;
  readonly decision: PermissionDecisionPayload;
  readonly tone?: "deny";
}

export const PERMISSION_CHOICES: readonly Choice[] = [
  {
    label: "Allow once",
    hint: "This request only",
    shortcut: 1,
    decision: { behavior: "allow", scope: "once" },
  },
  {
    label: "Allow for session",
    hint: "Allow this tool for this session",
    shortcut: 2,
    decision: { behavior: "allow", scope: "session" },
  },
  {
    label: "Deny",
    hint: "Reject this request",
    shortcut: 3,
    decision: { behavior: "deny", reason: "denied in AgenC Desktop" },
    tone: "deny",
  },
];

/**
 * A Goal run's steps share one session in Core, so its session scope is the
 * run: the same request is not asked again by this step or a later one.
 */
const GOAL_RUN_CHOICES: readonly Choice[] = PERMISSION_CHOICES.map((choice) =>
  choice.decision.behavior === "allow" && choice.decision.scope === "session"
    ? { ...choice, label: "Allow for this run", hint: "Do not ask again for this same request during the run" }
    : choice,
);

const OUTSIDE_AGENT_CHOICES: readonly Choice[] = PERMISSION_CHOICES
  .filter(choice => choice.decision.behavior === "deny" || choice.decision.scope === "once")
  .map(choice => ({ ...choice, shortcut: choice.decision.behavior === "deny" ? 2 : 1 }));

/** The answers a card offers, named for where the request came from. */
export function permissionChoicesFor(
  permission: Pick<PendingPermission, "goalRun"> & { readonly sessionId?: string },
): readonly Choice[] {
  // The person's own Claude Code or Codex asks: Desktop answers that one
  // request and grants nothing beyond what the CLI's own settings would.
  if (isOutsideChatId(permission.sessionId)) return OUTSIDE_AGENT_CHOICES;
  return permission.goalRun !== undefined ? GOAL_RUN_CHOICES : PERMISSION_CHOICES;
}

interface AskQuestion {
  readonly question: string;
  readonly header?: string;
  readonly multiSelect?: boolean;
  readonly options?: readonly { readonly label: string; readonly description?: string; readonly preview?: string }[];
  /** False: the agent takes only its options, no answer in the person's own words (Codex's `isOther`). */
  readonly isOther?: boolean;
}

/** AskUserQuestion arrives as a permission whose input holds the questions. */
function askQuestionsOf(permission: PendingPermission): readonly AskQuestion[] {
  if (permission.toolName !== "AskUserQuestion") return [];
  const input = permission.input;
  if (input === null || typeof input !== "object") return [];
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions)) return [];
  return questions.filter(
    (entry): entry is AskQuestion =>
      entry !== null &&
      typeof entry === "object" &&
      typeof (entry as AskQuestion).question === "string",
  );
}

/**
 * The plan as the user reads it before deciding. Formatting is the costly
 * part of the sheet, so it is memoized: the sheet re-renders whenever the
 * composer moves, and that must not format the plan again.
 */
const PlanText = memo(function PlanText({
  text,
  fileName,
}: {
  readonly text: string;
  readonly fileName: string | null;
}): ReactNode {
  const preview = planPreview(text);
  const shown = preview.formatted.length + preview.plain.length;
  return (
    <>
      {/* A plan is read, not browsed: its links show their target and never open,
          and math, charts and diagrams show their whole source. */}
      <Markdown text={preview.formatted} inertLinks literalRich />
      {preview.plain.length > 0 && (
        <>
          <p className="plan-sheet-note">The rest of the plan is shown as plain text.</p>
          <pre className="plan-sheet-plain">{preview.plain}</pre>
        </>
      )}
      {preview.hidden > 0 && (
        <p className="plan-sheet-note">
          {`Showing the first ${shown.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters.`}
          {fileName !== null && ` The full plan is in ${fileName}.`}
          {" A plan this long cannot be approved here. Keep planning to get a shorter one."}
        </p>
      )}
    </>
  );
});

function InlinePlanActions({ approvable, respond, disabled }: {
  readonly approvable: boolean;
  readonly respond: (decision: PermissionDecisionPayload) => void;
  readonly disabled: boolean;
}): ReactNode {
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState("");
  return revising ? <form className="tl-plan-feedback" onSubmit={event => {
    event.preventDefault();
    const note = feedback.trim();
    respond({ behavior: "allow", scope: "once", exitPlan: { action: "revise", ...(note ? { feedback: note } : {}) } });
  }}>
    <label>Requested changes <textarea autoFocus placeholder="Optional feedback" value={feedback} disabled={disabled}
      onChange={event => setFeedback(event.target.value)} /></label>
    <div className="tl-plan-actions">
      <button type="button" className="btn-secondary" disabled={disabled} onClick={() => setRevising(false)}>Back</button>
      <button type="submit" className="btn-primary ask-send" disabled={disabled}>Send</button>
    </div>
  </form> : <div className="tl-plan-actions">
    <button type="button" className="btn-secondary" disabled={disabled} onClick={() => setRevising(true)}>Keep planning</button>
    <button type="button" className="btn-primary" disabled={disabled || !approvable}
      onClick={() => { if (approvable) respond({ behavior: "allow", scope: "once", exitPlan: { action: "approve" } }); }}>Implement plan</button>
  </div>;
}

export function PermissionDialog({
  permission,
  onRespond,
  inline = false,
  pathInPreview,
  cwd,
  changePreview,
  disabled = false,
}: {
  readonly pathInPreview?: string;
  readonly permission: PendingPermission;
  readonly inline?: boolean;
  readonly cwd?: string | undefined;
  readonly changePreview?: ReactNode;
  /** The inline card cannot be answered now (a retired request, an answer on its way): each control says so itself. */
  readonly disabled?: boolean;
  readonly onRespond: (
    pendingId: string,
    decision: PermissionDecisionPayload,
  ) => void;
}): ReactNode {
  const present = (node: ReactNode, host: HTMLElement | undefined): ReactNode => inline ? node : createPortal(node, host!);
  // An overwrite opens its preview by default: seeing it must not require a
  // click, since "Allow once" is reachable without ever opening Details.
  const opensByDefault = (): boolean => !inline && permission.fileWritePreview?.kind === "existing";
  const [showInput, setShowInput] = useState(opensByDefault);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [freeText, setFreeText] = useState("");
  // multiSelect only: option indices picked for the question on screen.
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const headingId = useId();
  const inputId = useId();
  const summaryId = useId();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  // An ExitPlanMode input holds the whole plan; serialize it once, not per render.
  const input = useMemo(() => {
    if (!inline || permission.input === null || typeof permission.input !== "object" || Array.isArray(permission.input)) return describeInput(permission.input);
    // Core's transport proof is not an argument the person is approving.
    // Keep the original request untouched for all responses.
    return describeInput(Object.fromEntries(Object.entries(permission.input).filter(([key]) =>
      key !== "__agencSessionAllowedRoots" && key !== "__agencSessionAllowedRootsSig")));
  }, [permission.input, inline]);
  // Command chains stay intact. CSS clips the one-line preview; the full
  // input is available in the disclosure before the user makes a decision.
  const inputSummary = summarizeToolInput(permission.input);
  const summary = inputSummary === pathInPreview ? null : inputSummary;
  const writeStatus = fileWriteStatus(permission.toolName, permission.fileWritePreview, inline === true);
  const questions = askQuestionsOf(permission);
  const current = questions[step];
  const isPlanExit = permission.toolName === "ExitPlanMode";
  const ordinary = current === undefined && !isPlanExit;
  // A sub-agent's request is answered here, in its parent's session: say
  // whose it is, or it reads as the parent asking for something it never ran.
  const subAgentTitle = subAgentRequestTitle(permission);
  const reason = permission.reason?.trim();
  // Core's own reason often only restates which tool asked ("Permission
  // required to use exec_command"): the heading says it, the chip names it.
  const duplicateJobReason = inline && permission.jobWorktree && reason?.startsWith("AgenC requested permissions to write ")
    && reason.endsWith("but you haven't granted it yet.") && (pathInPreview || permission.toolName === "apply_patch");
  const meaningfulReason = reason && !duplicateJobReason && !/^tool requires user interaction\.?$/i.test(reason)
    && !isDefaultPermissionReason(reason, permission.toolName) && reason !== summary
    ? withPlainToolName(reason, permission.toolName) : null;

  useEffect(() => {
    setShowInput(opensByDefault());
    setStep(0);
    setAnswers({});
    setFreeText("");
    setPicked(new Set());
  }, [permission.pendingId]);

  const respond = (decision: PermissionDecisionPayload): void => {
    onRespond(permission.pendingId, decision);
  };

  // Ordinary consent is a full-width card; questions and plans stay attached.
  const box = useComposerAnchoredBox(
    { inset: ordinary ? 0 : 22, gap: ordinary ? 8 : 0, enabled: !inline },
    permission.pendingId, showInput, step,
  );

  // Number keys answer this sheet and nothing else. Typing and Enter never
  // do: a digit typed into the composer is text, and Enter activates the
  // focused control, so Tab to "No, keep planning" and Enter keeps planning.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (inline) return;
      const sheet = sheetRef.current;
      const digit = sheetShortcutDigit(event, sheet);
      if (digit === null) return;
      // Tool decisions retain their shortcuts even when visually reordered.
      const button = ordinary
        ? sheet?.querySelector<HTMLButtonElement>(`[data-permission-choice="${digit}"]`)
        : sheet?.querySelectorAll<HTMLButtonElement>(".perm-choice")[digit - 1];
      if (button === null || button === undefined || button.disabled) return;
      event.preventDefault();
      button.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (current !== undefined) {
    const last = step + 1 >= questions.length;
    const isMulti = current.multiSelect === true;
    const answerWith = (label: string): void => {
      const merged = { ...answers, [current.question]: label };
      setAnswers(merged);
      if (!last) {
        setStep(step + 1);
        setPicked(new Set());
        return;
      }
      // The answers ride the approval: that is where the tool reads them.
      respond({
        behavior: "allow",
        scope: "once",
        askUserQuestionInput: {
          ...(permission.input as Record<string, unknown>),
          answers: merged,
        },
      });
    };
    const togglePicked = (index: number): void => {
      setPicked((existing) => {
        const next = new Set(existing);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });
    };
    // Every label picked so far, in the order the options were shown: the
    // same join Core's own picker sends when it answers a multiSelect
    // question, so the tool reads an identical answer either way.
    const confirmMulti = (): void => {
      const label = [...picked]
        .sort((a, b) => a - b)
        .map((index) => current.options?.[index]?.label)
        .filter((value): value is string => typeof value === "string")
        .join(", ");
      if (label.length > 0) answerWith(label);
    };
    return present(
      <div
        ref={sheetRef}
        className="perm-sheet ask-sheet"
        {...(inline ? { role: "group", "aria-label": current?.question } : {})}
        style={inline || box === null ? undefined : { ...box, position: "fixed" }}
      >
        <div className="perm-sheet-head">
          {(!inline || !current.header) && <span className="perm-sheet-target">Question</span>}
          {current.header !== undefined && (
            <span className="perm-sheet-reason">{current.header}</span>
          )}
          {questions.length > 1 && (
            <span className="ask-pager">
              {step + 1} of {questions.length}
            </span>
          )}
        </div>
        <div className="ask-question">{current.question}</div>
        {(current.options ?? []).map((option, index) => (
          <button
            key={option.label}
            type="button"
            className={`perm-choice ${isMulti && picked.has(index) ? "picked" : ""}`}
            aria-pressed={isMulti ? picked.has(index) : undefined}
            // A multiSelect option toggles: only the Confirm action below
            // answers the question, so no digit press ever submits by itself.
            onClick={() => (isMulti ? togglePicked(index) : answerWith(option.label))}
          >
            <span className="perm-choice-icon ask-index" aria-hidden={inline || undefined}>{index + 1}</span>
            <span className="perm-choice-label">{option.label}</span>
            {option.description !== undefined && (
              <span className="perm-choice-hint">{option.description}</span>
            )}
            {option.preview !== undefined && (
              <pre className="perm-choice-preview">{option.preview}</pre>
            )}
          </button>
        ))}
        {isMulti && (
          <div className="ask-multi-actions">
            <button
              type="button"
              className="ask-send ask-multi-confirm"
              disabled={picked.size === 0}
              onClick={confirmMulti}
            >
              Confirm
            </button>
          </div>
        )}
        {inline && step > 0 && <button type="button" className="ask-skip ask-back" onClick={() => { setStep(step - 1); setPicked(new Set()); setFreeText(""); }}>Back</button>}
        <div className="ask-free">
          {/* An agent that takes only its options (Codex's isOther false) gets no box for own words. */}
          {current.isOther !== false && <input
            type="text"
            aria-label={inline ? `Answer to ${current.question}` : undefined}
            placeholder="or type your own answer"
            value={freeText}
            onChange={(event) => setFreeText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || freeText.trim().length === 0) return;
              event.preventDefault();
              answerWith(freeText.trim());
              setFreeText("");
            }}
          />}
          {/* Typing an answer needs somewhere to go. Enter always worked,
              but with only Skip on screen the box read as decoration. */}
          {freeText.trim().length > 0 && current.isOther !== false ? (
            <button
              className="ask-send"
              onClick={() => {
                answerWith(freeText.trim());
                setFreeText("");
              }}
            >
              Send
            </button>
          ) : null}
          {(inline || freeText.trim().length === 0) && (
            <button
              className="ask-skip"
              onClick={() =>
                respond({ behavior: "deny", reason: "skipped in AgenC Desktop" })
              }
            >
              Skip
            </button>
          )}
        </div>
      </div>,
      inline ? undefined : document.body,
    );
  }

  if (isPlanExit) {
    // The plan is what this sheet asks about. Without it on screen the
    // user approves a plan they have never read.
    const plan = planApprovalOf(permission);
    const fileName = inline || plan.filePath === null ? null : planFileName(plan.filePath);
    // Browser previews zoom the root with CSS zoom, which also scales
    // viewport units; the native app zooms natively and reads 1 here.
    const zoom = inline ? 1 : Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    return present(
      <div
        ref={sheetRef}
        className="perm-sheet ask-sheet"
        role="dialog"
        aria-labelledby={headingId}
        style={inline || box === null ? undefined : {
          ...box,
          position: "fixed",
          // The plan scrolls inside its own frame. The sheet only scrolls
          // when the window is too short for the heading and both choices.
          maxHeight: `calc(100vh / ${zoom} - ${box.bottom + 12}px)`,
          overflowY: "auto",
          ...({ "--plan-sheet-zoom": String(zoom) } as CSSProperties),
        }}
      >
        <div className="perm-sheet-head">
          <span className="perm-sheet-target" id={headingId}>{inline ? "Plan approval" : "Implement this plan?"}</span>
          {fileName !== null && (
            <span className="plan-sheet-file" title={plan.filePath ?? undefined}>{fileName}</span>
          )}
        </div>
        <div className="plan-sheet-body" role="region" aria-label="Plan" tabIndex={inline ? undefined : 0}>
          {plan.conflict ? (
            <p className="plan-sheet-note">{inline ? "Conflicting plans" : "This request carries two different versions of the plan, so it cannot be approved. Keep planning to get one plan."}</p>
          ) : plan.text === null ? (
            <p className="plan-sheet-note">{inline ? "Plan missing" : "This request did not include a plan, so there is nothing to approve."}</p>
          ) : (
            <PlanText text={plan.text} fileName={fileName} />
          )}
        </div>
        {inline ? <InlinePlanActions key={permission.pendingId} approvable={plan.approvable} respond={respond} disabled={disabled} /> : <>
        <button
          className="perm-choice"
          disabled={!plan.approvable}
          onClick={() => {
            if (!plan.approvable) return;
            respond({
              behavior: "allow",
              scope: "once",
              exitPlan: { action: "approve" },
            });
          }}
        >
          <span className="perm-choice-icon ask-index" aria-hidden={inline || undefined}>1</span>
          <span className="perm-choice-label">Yes, implement this plan</span>
          <span className="perm-choice-hint">
            {plan.approvable ? "Leaves plan mode and starts work"
              : plan.text !== null && !plan.conflict ? "Too long to show in full" : "Needs one plan to approve"}
          </span>
        </button>
        <button
          className="perm-choice"
          onClick={() =>
            respond({
              behavior: "allow",
              scope: "once",
              exitPlan: { action: "revise" },
            })
          }
        >
          <span className="perm-choice-icon ask-index" aria-hidden={inline || undefined}>2</span>
          <span className="perm-choice-label">No, keep planning</span>
          <span className="perm-choice-hint">Stays in plan mode to revise</span>
        </button></>}
      </div>,
      inline ? undefined : document.body,
    );
  }

  const tool = toolDisplayName(permission.toolName ?? "");
  const preview = permission.fileWritePreview;
  const fileWrite = tool === "Write a file";
  const operation = fileWrite && preview?.kind === "missing" ? "Create a file"
    : fileWrite && (preview?.kind === "existing" || permission.existingWriteTarget) ? "Replace file contents" : tool;
  const inputRecord = permission.input && typeof permission.input === "object" ? permission.input as Record<string, unknown> : {};
  const targets = Array.isArray(inputRecord.paths) ? inputRecord.paths.filter((path): path is string => typeof path === "string") : [];
  const location = targets.length ? targets.map(path => approvalPath(path, cwd)).join("\n")
    : summary !== null && (summary === inputRecord.file_path || summary === inputRecord.path) ? approvalPath(summary, cwd) : summary;
  const visibleSummary = inline ? changePreview ? null : location : summary;
  const repeatedTarget = inline && (location || changePreview) && /^AgenC requested permissions .*but you haven't granted it yet\.?$/is.test(reason ?? "");
  const unknownMcpTarget = inline && /^Approve only if you trust this tool to perform no filesystem writes\. AgenC cannot determine write targets for MCP tool "[^"]+" on server "[^"]+"\. Allow once approves this call; allow for session approves this tool's calls for this session\. The current filesystem and network sandbox stays enabled\.?$/i.test(reason ?? "");
  const visibleReason = unknownMcpTarget ? "Write targets unknown" : repeatedTarget ? null : meaningfulReason;
  const outside = isOutsideChatId(permission.sessionId) || isOutsideChatId(permission.subAgent?.sessionId);
  const availableChoices = inline && outside
    ? permission.allowsChatScope ? PERMISSION_CHOICES : OUTSIDE_AGENT_CHOICES
    : permissionChoicesFor(permission);
  const allowed = [...availableChoices];
  const isSessionChoice = (choice: Choice): boolean => choice.decision.behavior === "allow" && choice.decision.scope === "session";
  // A Core chat's card says what Core's session grant covers (coreSessionGrant.ts), and offers none
  // when Core would allow this call only. A Goal run's choice is worded for the run already.
  const coreGrant = inline && !outside && permission.goalRun === undefined && permission.kind === undefined
    ? coreSessionChoice(coreSessionGrant(permission))
    : undefined;
  const choices = inline
    ? [...allowed.filter(choice => choice.tone === "deny"), ...allowed.filter(choice => choice.tone !== "deny")]
        .filter(choice => coreGrant !== null || !isSessionChoice(choice))
        .map(choice => outside && permission.allowsChatScope && isSessionChoice(choice)
          ? { ...choice, hint: "Allow later changes to these targets in this chat" }
          : coreGrant !== undefined && coreGrant !== null && isSessionChoice(choice)
            ? { ...choice, inlineLabel: coreGrant.label, hint: coreGrant.hint }
            : choice)
    : allowed.reverse();
  const sheet = (
    <div
      className="perm-sheet permission-request"
      ref={sheetRef}
      role="dialog"
      aria-labelledby={headingId}
      aria-describedby={visibleSummary !== null ? summaryId : undefined}
      style={inline || box === null ? undefined : { ...box, position: "fixed", maxHeight: `calc(100vh - ${box.bottom + 12}px)` }}
    >
      <div className="permission-request-header">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <path d="M8 1.7 13 3.6v4.1c0 3.1-2.4 5.3-5 6.6-2.6-1.3-5-3.5-5-6.6V3.6L8 1.7Z" {...stroke} />
          <path d="M8 5v3.2M8 10.4v.1" {...stroke} />
        </svg>
        <h2 id={headingId}>{subAgentTitle ?? (inline ? operation : "Permission required")}</h2>
        {/* The tool's plain name; its id stays one hover away. */}
        {(!inline || subAgentTitle) && permission.toolName !== undefined && (
          <span className="permission-request-tool" title={permission.toolName}>{toolDisplayName(permission.toolName)}</span>
        )}
      </div>
      {visibleSummary !== null && <div id={summaryId} className="permission-request-summary" title={visibleSummary}>{visibleSummary}</div>}
      {visibleReason !== null && <p className="permission-request-reason" title={visibleReason}>{visibleReason}</p>}
      {/* Always visible, never only inside the collapsed Details below: an
          overwrite must not be approvable without this on screen. */}
      {inline && fileWrite && preview?.kind !== "missing" && preview?.kind !== "existing" && !permission.existingWriteTarget && <p className="permission-request-write-status">May overwrite existing contents</p>}
      {inline && preview?.kind === "unavailable" && <p className="permission-request-write-status">{preview.reason}</p>}
      {(!inline || !fileWrite) && writeStatus !== null && <p className="permission-request-write-status">{writeStatus}</p>}
      {inline && typeof inputRecord.grantRoot === "string" && <div className="permission-request-summary">Write access: {approvalPath(inputRecord.grantRoot, cwd)}</div>}
      {changePreview}
      {input !== null && (!inline || showInput) && <div id={inputId} className={`perm-sheet-drawer ${showInput ? "open" : ""}`} aria-hidden={!showInput} inert={!showInput}>
        <div>
          {/* The full content an overwrite would replace: bounded, scrollable,
              always plain text. The other two states are already said above. */}
          {permission.fileWritePreview?.kind === "existing" && (
            <div className="perm-sheet-file-preview">
              <div className="perm-sheet-file-preview-label">Current content</div>
              <pre className="perm-sheet-input perm-sheet-file-preview-body">{permission.fileWritePreview.content}</pre>
            </div>
          )}
          {unknownMcpTarget && <p>{reason}</p>}
          <pre className="perm-sheet-input">{input}</pre>
        </div>
      </div>}
      <div className="permission-request-footer">
        {input !== null && (
          <button
            type="button"
            className="permission-request-details"
            aria-expanded={showInput}
            aria-controls={inputId}
            disabled={disabled}
            onClick={() => setShowInput((value) => !value)}
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d={showInput ? "M4 9.8 8 5.8l4 4" : "M4 6.2 8 10.2l4-4"} {...stroke} />
            </svg>
            Details
          </button>
        )}
        <div className="permission-request-actions">
          {choices.map((choice) => (
            <button key={choice.shortcut} type="button"
              className={`permission-decision ${choice.tone ?? (choice.shortcut === 1 ? "primary" : "")}`}
              data-permission-choice={choice.shortcut}
              aria-keyshortcuts={inline ? undefined : String(choice.shortcut)}
              aria-description={choice.hint}
              title={inline ? choice.hint : `${choice.hint} (${choice.shortcut})`}
              disabled={disabled}
              onClick={() => respond(choice.decision)}>
              {inline ? choice.inlineLabel ?? (choice.label === "Allow for session" ? "Allow for this chat" : choice.label) : choice.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return present(sheet, inline ? undefined : document.body);
}
