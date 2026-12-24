/**
 * The right-column home for a running swarm, shaped like a background-tasks
 * tray: a "Running" list of the active session's spawned agents — task name,
 * elapsed, tokens, tool uses — and a per-agent drill-in showing the prompt it
 * was spawned with plus its live status. Parallel agents never render inline
 * in the transcript; the composer's "N agents working" indicator opens this
 * pane, and closing it loses nothing — the same click brings it back.
 */

import { useEffect, useState, type ReactNode } from "react";

import { formatCount } from "../store.js";
import { agentLanesFrom, type AgentLane } from "./SwarmCard.js";
import { describeInput, fileWriteStatus, permissionChoicesFor, statedReason } from "./PermissionDialog.js";
import { exactText, readableText } from "../../../shared/exactText.js";
import { ApprovalText, approvalSubject, approvalTerms } from "./approvalText.js";
import type { TranscriptItem } from "../sessionProjection.js";
import type {
  PendingPermission,
  PermissionDecisionPayload,
} from "../../../shared/types.js";
import {
  isRequestFromSubAgent,
  subAgentRequestTitle,
} from "../../../shared/subAgentApproval.js";
import { isKnownTool, wholeReason } from "../../../shared/toolNames.js";

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

interface AgentRow extends AgentLane {
  readonly threadId?: string;
  readonly nickname?: string;
  readonly roleName?: string;
  readonly prompt?: string;
  readonly provider?: string;
  readonly model?: string;
}

function rowsFrom(
  items: readonly TranscriptItem[],
  turnActive: boolean,
): readonly AgentRow[] {
  const tools = items.filter(
    (item): item is ToolItem => item.kind === "tool",
  );
  // Once the turn is over nothing is still working, no matter what the
  // last status said: a wait that timed out names nobody, and without
  // this the lane sat under "Running" with a climbing clock forever.
  const lanes = agentLanesFrom(tools, !turnActive);
  return lanes.map((lane) => {
    const source = tools.find((item) => item.id === lane.id);
    const input = (source?.input ?? {}) as Record<string, unknown>;
    const prompt =
      source?.agent?.prompt ??
      (typeof input.message === "string" ? input.message : undefined);
    return {
      ...lane,
      ...(source?.agent?.threadId !== undefined
        ? { threadId: source.agent.threadId }
        : {}),
      ...(source?.agent?.nickname !== undefined
        ? { nickname: source.agent.nickname }
        : {}),
      ...(source?.agent?.roleName !== undefined
        ? { roleName: source.agent.roleName }
        : {}),
      ...(prompt !== undefined ? { prompt } : {}),
    };
  });
}

/**
 * Live-observed lane starts, at module scope so closing and reopening the
 * pane mid-swarm keeps the clock. Only a fallback for lanes whose status
 * telemetry carries no event timestamps yet.
 */
const laneStartedAt = new Map<string, number>();

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/**
 * A sub-agent's pending approval, answerable from the pane: its request is
 * what the lane is stuck on, so "working..." alone reads as a hang.
 */
function SubAgentApproval({
  permission,
  onRespond,
}: {
  readonly permission: PendingPermission;
  readonly onRespond: (pendingId: string, decision: PermissionDecisionPayload) => void;
}): ReactNode {
  const title = subAgentRequestTitle(permission) ?? "Permission required";
  const summary = approvalSubject(permission.input);
  const input = describeInput(permission.input);
  const whole = wholeReason(permission);
  const lines = [...approvalTerms(permission.input, undefined, permission.toolName), whole === undefined ? statedReason(permission, summary) : null,
    fileWriteStatus(permission.toolName, permission.fileWritePreview, false)].filter((line) => line !== null);
  return (
    <div
      className="agents-approval"
      role="group"
      aria-label={title}
      data-agents-approval={permission.pendingId}
    >
      <div className="agents-approval-title">{title}</div>
      {summary !== null && <ApprovalText className="agents-approval-summary" text={summary} />}
      {lines.map((line) => <p key={line} className="permission-request-term">{line}</p>)}
      {whole !== undefined && <p className="agents-approval-words">{readableText(whole)}</p>}
      {input !== null && (
        <details open={summary === null || !isKnownTool(permission.toolName ?? "")}>
          <summary>Details</summary>
          <pre className="agents-approval-input">{exactText(input)}</pre>
        </details>
      )}
      <div className="agents-approval-actions">
        {permissionChoicesFor(permission).map((choice) => (
          <button
            key={choice.shortcut}
            type="button"
            className={`agents-approval-choice${choice.tone === "deny" ? " deny" : ""}`}
            title={choice.hint}
            onClick={() => onRespond(permission.pendingId, choice.decision)}
          >
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AgentsPane({
  items,
  turnActive,
  wide,
  onToggleWide,
  onClose,
  windowStrip = false,
  trailing = null,
  permissions = [],
  onRespondPermission = () => {},
}: {
  readonly items: readonly TranscriptItem[];
  /** This session's pending requests; the pane shows its sub-agents' ones. */
  readonly permissions?: readonly PendingPermission[];
  readonly onRespondPermission?: (
    pendingId: string,
    decision: PermissionDecisionPayload,
  ) => void;
  /** First pane of the column: its header is the window strip beside the chat topbar. */
  readonly windowStrip?: boolean;
  /** Window controls the strip hosts after its own buttons on frameless platforms. */
  readonly trailing?: ReactNode;
  readonly turnActive: boolean;
  readonly wide: boolean;
  readonly onToggleWide: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const rows = rowsFrom(items, turnActive);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showFullPrompt, setShowFullPrompt] = useState(false);
  const [, forceTick] = useState(0);
  const anyRunning = turnActive && rows.some((row) => row.state === "running");
  useEffect(() => {
    if (!anyRunning) return undefined;
    const timer = window.setInterval(
      () => forceTick((value) => value + 1),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [anyRunning]);
  for (const row of rows) {
    // Seed the live fallback only while the lane is actually running; a
    // lane first seen already finished has no honest wall clock here.
    if (row.state === "running" && !laneStartedAt.has(row.id)) {
      laneStartedAt.set(row.id, row.startedAt ?? Date.now());
    }
  }
  const elapsedOf = (row: AgentRow): string | null => {
    const started = row.startedAt ?? laneStartedAt.get(row.id);
    if (started === undefined) return null;
    if (row.state === "running") {
      return formatElapsed(Math.max(0, Date.now() - started));
    }
    // A finished lane with no terminal timestamp has no honest duration —
    // better no clock than a frozen 0s or one that keeps climbing.
    if (row.finishedAt === undefined) return null;
    return formatElapsed(Math.max(0, row.finishedAt - started));
  };

  const open = openId !== null ? rows.find((row) => row.id === openId) : null;
  const subAgentRequests = permissions.filter(
    (permission) => permission.subAgent !== undefined,
  );
  const requestOf = (row: AgentRow): PendingPermission | undefined =>
    subAgentRequests.find((permission) => isRequestFromSubAgent(permission, row));
  const openRequest = open !== null && open !== undefined ? requestOf(open) : undefined;
  const running = rows.filter((row) => row.state === "running");
  const done = rows.filter((row) => row.state !== "running");

  const card = (row: AgentRow): ReactNode => (
    <div className="agents-card" key={row.id}>
      <div className="agents-card-title">{row.name.replace(/_/g, " ")}</div>
      <div className="agents-card-meta">
        {row.nickname !== undefined && row.nickname.length > 0 && (
          <span>{row.nickname}</span>
        )}
        <span className="agents-card-kind">
          {row.roleName ?? row.kind}
        </span>
        {row.provider !== undefined && row.model !== undefined && <span className="agents-card-model">{row.provider} · {row.model.replace(/-/g, " ")}</span>}
        {elapsedOf(row) !== null && <span>{elapsedOf(row)}</span>}
        {row.failed === true && <span className="agents-card-failed">failed</span>}
        {row.terminalReason === "step_limit" && <span>partial: step limit</span>}
        {requestOf(row) !== undefined && (
          <span className="agents-card-waiting">needs approval</span>
        )}
      </div>
      <div className="agents-card-stats">
        {row.tokens !== undefined && (
          <span>
            <span className="agents-num">{formatCount(row.tokens)}</span>
            {" tokens"}
          </span>
        )}
        {row.toolUses !== undefined && (
          <span>
            <span className="agents-num">{row.toolUses}</span>
            {row.toolUses === 1 ? " tool use" : " tool uses"}
          </span>
        )}
        <button
          type="button"
          className="agents-card-link"
          onClick={() => {
            setShowFullPrompt(false);
            setOpenId(row.id);
          }}
        >
          View transcript
        </button>
      </div>
    </div>
  );

  return (
    <section className={`agents-pane ${wide ? "wide" : ""}`}>
      <header className={`agents-pane-head${windowStrip ? " pane-window-strip" : ""}`}>
        {open !== null && open !== undefined ? (
          <button
            type="button"
            className="agents-back"
            aria-label="Back to the agent list"
            onClick={() => setOpenId(null)}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path
                d="m10 3-5 5 5 5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : null}
        <span className="agents-pane-title">
          {open !== null && open !== undefined
            ? open.name.replace(/_/g, " ")
            : "Agents"}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="agents-head-btn"
          title={wide ? "Narrow the panel" : "Widen the panel"}
          onClick={onToggleWide}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              d="M3 8h10M6 5 3 8l3 3M10 5l3 3-3 3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button
          type="button"
          className="agents-head-btn"
          title="Close"
          onClick={onClose}
        >
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
            <path
              d="m4 4 8 8m0-8-8 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </button>
        {trailing}
      </header>

      {open !== null && open !== undefined ? (
        <div className="agents-detail">
          {open.prompt !== undefined && open.prompt.length > 0 && (
            <div className="agents-detail-prompt">
              <div
                className={`agents-detail-prompt-text ${
                  showFullPrompt ? "full" : ""
                }`}
              >
                {open.prompt}
              </div>
              {open.prompt.length > 420 && (
                <button
                  type="button"
                  className="agents-card-link"
                  onClick={() => setShowFullPrompt((value) => !value)}
                >
                  {showFullPrompt ? "Show less" : "Show more"}
                </button>
              )}
            </div>
          )}
          <div className="agents-detail-stats">
            {open.tokens !== undefined && (
              <span>
                <span className="agents-num">{formatCount(open.tokens)}</span>
                {" tokens"}
              </span>
            )}
            {open.toolUses !== undefined && (
              <span>
                <span className="agents-num">{open.toolUses}</span>
                {open.toolUses === 1 ? " tool use" : " tool uses"}
              </span>
            )}
            {elapsedOf(open) !== null && <span>{elapsedOf(open)}</span>}
            {open.nickname !== undefined && <span>{open.nickname}</span>}
            <span>{open.roleName ?? open.kind}</span>
            {open.provider !== undefined && open.model !== undefined && <span className="agents-card-model">{open.provider} · {open.model.replace(/-/g, " ")}</span>}
            {open.terminalReason === "step_limit" && <span>partial: step limit</span>}
          </div>
          {openRequest !== undefined ? (
            <SubAgentApproval permission={openRequest} onRespond={onRespondPermission} />
          ) : open.state === "running" ? (
            <div className="agents-detail-live">
              <span className="agents-live-dot" aria-hidden="true" />
              <span>working…</span>
            </div>
          ) : (
            open.output !== undefined &&
            open.output.length > 0 && (
              <pre className="agents-detail-output">{open.output}</pre>
            )
          )}
        </div>
      ) : (
        <div className="agents-list">
          {subAgentRequests.length > 0 && (
            <>
              <div className="agents-group-label">Waiting for your approval</div>
              {subAgentRequests.map((permission) => (
                <SubAgentApproval
                  key={permission.pendingId}
                  permission={permission}
                  onRespond={onRespondPermission}
                />
              ))}
            </>
          )}
          {running.length > 0 && (
            <>
              <div className="agents-group-label">Running ({running.length})</div>
              {running.map(card)}
            </>
          )}
          {done.length > 0 && (
            <>
              <div className="agents-group-label">Finished ({done.length})</div>
              {done.map(card)}
            </>
          )}
          {rows.length === 0 && (
            <div className="agents-empty">
              No agents in this turn yet. They appear here the moment the
              session spawns them.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
