import { DelegationAskBody } from "./JobCard.js";
import { delegateAgentLabel } from "../../../../shared/delegation.js";
import { CrossProviderConsentDialog } from "../CrossProviderConsentDialog.js";
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { sheetShortcutDigit } from "../sheetShortcuts.js";
import type { PendingElicitation, PendingPermission } from "../../../../shared/types.js";
import { PermissionDialog } from "../PermissionDialog.js";
import { ElicitationDialog } from "../ElicitationDialog.js";
import { approvalPath } from "../approvalPath.js";
import { DiffView, extractPatchInput } from "../DiffView.js";
import { DiffReviewProvider } from "../DiffReview.js";
import { lineDiff } from "../../turnModel.js";
import { isQuestionAsk, type AskActions, type TimelineAsk } from "./askHistory.js";
import "./asks.css";

export function askTitle(ask: TimelineAsk, cwd?: string): string {
  if (ask.type === "question") {
    const q = ask.request as PendingElicitation;
    return q.kind === "mcp" ? q.mcpMessage ?? "Question from a service" : (q.questions ?? []).map(item => item.question).join("; ");
  }
  const p = ask.request as PendingPermission;
  if (p.toolName === "ExitPlanMode") return "Plan approval";
  if (p.kind === "market_delegate" && p.delegation) return `Market job for ${delegateAgentLabel(p.delegation.agent)}`;
  if (/(?:^|[.])market_delegate$/.test(p.toolName ?? "")) return "Hand off a job";
  if (p.toolName === "AskUserQuestion") return "Agent question";
  const input = p.input && typeof p.input === "object" ? p.input as Record<string, unknown> : {};
  const path = [input.file_path, input.path].find((value): value is string => typeof value === "string");
  const targets = Array.isArray(input.paths) ? input.paths.filter((value): value is string => typeof value === "string") : [];
  const detail = [input.cmd, input.command, path && approvalPath(path, cwd), targets.map(target => approvalPath(target, cwd)).join(", "), input.url]
    .find(value => typeof value === "string" && value.length > 0);
  return `${permissionKind(p)}${detail ? `: ${detail}` : ""}`;
}
export function permissionKind(p: PendingPermission): string {
  if (p.kind === "cross_provider_spawn") return "Provider consent";
  if (p.kind === "market_delegate") return "Market job";
  const name = p.toolName ?? "";
  if (/market.*hire/i.test(name)) return "Market hire";
  if (/patch|edit|replace/i.test(name)) return "File edit";
  if (/write/i.test(name)) return "File write";
  if (/bash|shell|exec|command/i.test(name)) return "Command";
  if (/fetch|network|browse|web/i.test(name)) return "Network";
  return "Permission";
}
/** The change an approval would make, as apply_patch text the existing DiffView draws. */
export function approvalDiff(p: PendingPermission): string | null {
  const patch = extractPatchInput(p.input);
  if (patch) return patch;
  if (!/edit|write|replace/i.test(p.toolName ?? "") || !p.input || typeof p.input !== "object") return null;
  const input = p.input as Record<string, unknown>;
  const path = [input.file_path, input.path, input.filename, input.target_file].find((value): value is string => typeof value === "string") ?? "file";
  const existing = p.fileWritePreview?.kind === "existing" ? p.fileWritePreview.content : undefined;
  const old = input.old_string ?? input.oldString ?? input.old_str ?? existing;
  const next = input.new_string ?? input.newString ?? input.new_str ?? input.content;
  if (typeof next !== "string") return null;
  if (typeof old !== "string") {
    if (!/write/i.test(p.toolName ?? "") || p.fileWritePreview?.kind !== "missing") return null;
    const added = next.split("\n");
    if (added.at(-1) === "") added.pop();
    return ["*** Begin Patch", `*** Add File: ${path}`, ...added.map(line => `+${line}`), "*** End Patch"].join("\n");
  }
  const { hunk } = lineDiff(old, next);
  // A write over a file Core read: the whole file on both sides, so its lines are numbered from
  // the first. An edit's old and new strings are a fragment whose place in the file is not known.
  const wholeFile = old === existing && next === input.content;
  const before = hunk.filter(line => !line.startsWith("+")).length;
  const after = hunk.filter(line => !line.startsWith("-")).length;
  return ["*** Begin Patch", `*** Update File: ${path}`, ...(wholeFile ? [`@@ -1,${before} +1,${after} @@`] : []), ...hunk, "*** End Patch"].join("\n");
}
const PREVIEW_LINES = 200;
/** Cut a long patch to its first lines; DiffView still reads the cut text. */
function previewPatch(diff: string): { readonly text: string; readonly cut: boolean } {
  const all = diff.split("\n");
  if (all.length <= PREVIEW_LINES) return { text: diff, cut: false };
  return { text: all.slice(0, PREVIEW_LINES).join("\n"), cut: true };
}
export function AskLine({ ask, cwd }: { readonly ask: TimelineAsk; readonly cwd?: string | undefined }): ReactNode {
  if (ask.type === "permission" && ask.answer?.startsWith("Allowed") &&
    /(?:^|[.])market_delegate$/.test((ask.request as PendingPermission).toolName ?? "")) return null;
  return <div className="tl-ask-line" data-ask-state="answered">{(!isQuestionAsk(ask) || !ask.answer || /^(?:Denied|Skipped|Dismissed|Answered|No answer)$/.test(ask.answer)) && <span>{askTitle(ask, cwd)}</span>}<span>{ask.answer ?? "Answered"}</span></div>;
}
function InertAsk({ ask, panel, cwd }: { readonly ask: TimelineAsk; readonly panel: boolean; readonly cwd?: string | undefined }): ReactNode {
  const question = isQuestionAsk(ask);
  const permission = ask.type === "permission" ? ask.request as PendingPermission : undefined;
  const card = <section className={`tl-ask tl-ask-ended${panel ? " tl-ask-panel" : ""}`} data-ask-id={ask.id} data-ask-state="expired"
    aria-label={question ? "Agent question that ended" : "Approval request that ended"}>
    <div className="tl-ask-label">{question ? "question" : permissionKind(permission!).toLowerCase()}</div>
    <p className="tl-ask-title">{askTitle(ask, cwd)}</p>
    <p className="tl-ask-note" role="status">{ask.reason ?? "This request is no longer active."}</p>
  </section>;
  return panel ? <div className="tl-ask-panel-slot">{card}</div> : card;
}
export function AskCard({ ask, actions, panel = false, cwd }: { readonly ask: TimelineAsk; readonly actions?: AskActions; readonly panel?: boolean; readonly cwd?: string | undefined }): ReactNode {
  const cardRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!panel || ask.state !== "pending") return;
    const card = cardRef.current;
    const firstControl = () => card?.querySelector<HTMLElement>(".perm-choice, .ask-free input, .field input, .select-trigger, .dialog-actions button");
    firstControl()?.focus({ preventScroll: true });
    if (!card) return;
    // A form with several questions swaps its controls on each step: keep the keyboard in the card.
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      if (active === null || active === document.body || !active.isConnected) firstControl()?.focus({ preventScroll: true });
    });
    observer.observe(card, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ask.id, ask.state, panel]);
  if (ask.state === "answered") return <AskLine ask={ask} cwd={cwd} />;
  // A request that ended without an answer (its turn ended, the agent went) is a record, not a question:
  // no choices, dimmed or not, and its reason in plain words.
  if (ask.state === "expired") return <InertAsk ask={ask} panel={panel} cwd={cwd} />;
  const disabled = ask.state !== "pending" || ask.sending === true || actions === undefined;
  const question = isQuestionAsk(ask);
  if (question && !panel && ask.state === "pending") return null;
  const permission = ask.type === "permission" ? ask.request as PendingPermission : undefined;
  const input = permission?.input;
  const path = input && typeof input === "object"
    ? [("file_path" in input && input.file_path), ("path" in input && input.path)].find((v): v is string => typeof v === "string") : undefined;
  const diffText = permission ? approvalDiff(permission) : null;
  const root = permission?.jobWorktree;
  // Shorten only the file headers. Paths inside the proposed edits are content.
  const diff = root && diffText ? diffText.replace(/^(\*\*\* (?:Add File|Update File|Delete File|Move to): )(.+)$/gm,
    (_line, header: string, file: string) => header + (file.startsWith(root + "/") ? file.slice(root.length + 1) : file)) : diffText;
  const preview = diff !== null ? previewPatch(diff) : null;
  const previewDiff = preview && <DiffView patch={preview.text} displayPath={path => approvalPath(path, cwd)} scope={`proposed change ${ask.id}`} />;
  const respond: AskActions = {
    permission: (id, decision) => { if (!disabled) actions?.permission(id, decision); },
    question: (id, response) => { if (!disabled) actions?.question(id, response); },
  };
  function onQuestionKey(event: KeyboardEvent<HTMLElement>): void {
    if (disabled || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const card = event.currentTarget;
    if (event.key === "Escape" && !event.repeat && !card.querySelector('[aria-expanded="true"]')) {
      const skip = card.querySelector<HTMLButtonElement>(".ask-skip:not(.ask-back), .dialog-actions .btn-secondary");
      if (skip) { event.preventDefault(); event.stopPropagation(); skip.click(); }
      return;
    }
    const digit = sheetShortcutDigit(event.nativeEvent, card);
    const choice = digit && card.querySelectorAll<HTMLButtonElement>(".perm-choice")[digit - 1];
    if (choice) {
      event.preventDefault();
      choice.focus({ preventScroll: true });
      choice.click();
    }
  }
  const card = <section ref={cardRef} onKeyDown={panel ? onQuestionKey : undefined} className={`tl-ask${panel ? " tl-ask-panel" : ""}`} data-ask-id={ask.id} data-ask-state={ask.state} aria-label={question ? "Agent question" : "Approval request"}>
    {(!panel && (question || permission?.kind)) && <div className="tl-ask-label">{question ? "question" : permissionKind(permission!).toLowerCase()}</div>}
    {question && !panel ? <>
      <p>{askTitle(ask)}</p>
      <button type="button" disabled>Answer</button>
    </> : <fieldset disabled={disabled}>
      {permission?.kind === "market_delegate" && permission.delegation ? <>
        <DelegationAskBody detail={permission.delegation} />
        <div className="market-actions">
          <button type="button" className="market-button market-button-primary" disabled={disabled} onClick={() => respond.permission(permission.pendingId, { behavior: "allow", scope: "once" })}>Approve</button>
          <button type="button" className="market-button" disabled={disabled} onClick={() => respond.permission(permission.pendingId, { behavior: "deny" })}>No thanks</button>
        </div>
      </> : permission ? <>
        {permission.kind === "cross_provider_spawn"
          ? <CrossProviderConsentDialog inline disabled={disabled} permission={permission} position={1} total={1} onRespond={respond.permission} />
          : <PermissionDialog inline disabled={disabled} {...(root && preview && path ? { pathInPreview: path } : {})} permission={permission} onRespond={respond.permission} cwd={cwd}
              changePreview={preview && <details open>
                <summary>Change preview</summary>
                <div className="tl-diff tl-ask-diff">
                  {ask.state === "pending" ? previewDiff
                    // A retired request takes no line comments: its preview is plain lines, with nothing to press.
                    : <DiffReviewProvider onSend={() => false} onReview={() => {}}>{previewDiff}</DiffReviewProvider>}
                </div>
                {preview.cut && <p className="tl-ask-note">First {PREVIEW_LINES} lines. Full input in Details.</p>}
              </details>} />}
      </> : <ElicitationDialog inline elicitation={ask.request as PendingElicitation} onRespond={respond.question} />}
    </fieldset>}
    {ask.reason && <p className="tl-ask-note" role="status">{ask.reason}</p>}
    {ask.sending && ask.state === "pending" && <p className="tl-ask-note" role="status">Sending answer…</p>}
    {ask.error && <p className="tl-ask-note" role="alert">{ask.error}</p>}
  </section>;
  return panel ? <div className="tl-ask-panel-slot">{card}</div> : card;
}
