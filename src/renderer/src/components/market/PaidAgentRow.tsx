import {
  imageId,
  imageGroupOf,
  type AgentImageId,
  type ImageAction,
} from "../../../../shared/agentRoomImage.js";
import { AgentImageRow } from "./AgentImageRow.js";
import {
  paidRoomAgents,
  paidAgentProviders,
  isPaidRoomAgent,
  type PaidAgentChoice,
  type PaidRoomAgent,
} from "../../../../shared/paidRoomAgents.js";
import { useId, useState, type FormEvent } from "react";
import { businessRefusalView, roomMissing, usesOwnCredential } from "./paidAgentChoice.js";
import type { MarketEarningState } from "../../../../shared/market.js";
import { CODEX_PLAN_UNAVAILABLE, paidJobsOff } from "../../../../shared/paidAgent.js";
import { PLAN_CALL_LINE } from "../../../../shared/codexPlanMinimum.js";

/** Agents that use the seller's own login on this computer. */
const OWN_LOGIN = {
  "claude-code": { line: "Uses your Claude Code login on this computer." },
  "codex-plan": { line: "Uses your Codex login on this computer (ChatGPT plan)." },
} as const;
type OwnLogin = keyof typeof OWN_LOGIN;
const ownLogin = (v: unknown): v is OwnLogin => v === "claude-code" || v === "codex-plan";
export function notSignedInLine(agent: OwnLogin, saved: boolean): string {
  const program = agent === "codex-plan" ? "Codex" : "Claude Code";
  const choice = agent === "codex-plan" ? "the ChatGPT plan" : "Claude Code";
  return saved
    ? `Paid jobs could not use your saved ${program} login. Open ${program} and sign in. If ${program} is not installed, install it first. Then pick another agent here, then ${choice} again.`
    : `${program} is not signed in on this computer. Open ${program} and sign in. After you sign in, click Check again.`;
}

export function PaidAgentRow({
  state,
  onSaved,
}: {
  state: NonNullable<MarketEarningState["paidAgent"]>;
  onSaved: (s: MarketEarningState) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState<PaidRoomAgent | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  // Set only when an own-login choice was refused for its login (not for a missing room or a room change).
  const [refusal, setRefusal] = useState<{ signIn: boolean } | null>(null);
  const [error, setError] = useState("");
  const choice = editing ?? state.choice;
  // The ChatGPT plan takes no paid jobs in this version (`paidJobsOff`). Picked, or chosen before, it shows one line
  // in place of its sign-in or login line, offers no room download, and is never saved: another agent can be picked.
  const planOff = paidJobsOff(choice);
  const focused = choice !== "core" && !planOff ? state.images?.find((image) => image.id === imageId(choice)) : undefined;
  const ready = !focused || (focused.installed && focused.progress?.phase !== "removing");
  const canGet = (id: AgentImageId) => state.images?.some((image) => image.id === id);
  const savedChoice = editing !== state.choice && state.profiles?.some(p => p.id === editing && p.saved);
  const ownKey = state.profiles?.find((p) => p.id === choice)?.own;
  const firstCall = state.profiles?.find((p) => p.id === choice)?.firstCallCents;
  const unavailable = state.profiles?.find((p) => p.id === choice)?.unavailable;
  const keyLabel = state.profiles?.find((p) => p.id === editing)?.keyLabel;
  const inUse = state.choice !== "core" ? imageGroupOf(state.choice) : null;
  const rows = focused ? [focused] : [];
  for (const image of state.images ?? []) {
    if (
      (image.installed || image.hasFiles || image.have > 0 || image.progress || image.error) &&
      !rows.some((row) => row.group === image.group)
    )
      rows.push(image);
  }
  const imageAction = async (action: ImageAction, agent: AgentImageId) => {
    setBusy(true);
    setError("");
    try {
      const result = await window.agenc.marketAgentRoomImage(action, agent);
      onSaved(result.state);
      if (!result.ok) setError(result.message);
    } catch {
      setError("The room could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  const checkLogin = async (agent: OwnLogin) => {
    setBusy(true);
    setError("");
    setRefusal(null);
    setReceipt(null);
    try {
      const result = await window.agenc.marketCheckPaidLogin(agent);
      if (result.ok) setReceipt(result.receipt);
      else setError(result.message);
    } catch { setError("The login could not be checked. Try again."); }
    finally { setBusy(false); }
  };
  const cancel = () => {
    setEditing(null);
    setError("");
    setRefusal(null);
    setReceipt(null);
    setNeedsProject(false);
  };
  const save = async (choice: PaidAgentChoice, token?: string) => {
    if (ownLogin(choice) && !receipt) return;
    setBusy(true);
    setError("");
    setRefusal(null);
    try {
      const result = ownLogin(choice) && receipt
        ? await window.agenc.marketSetPaidAgent(choice, undefined, receipt)
        : await window.agenc.marketSetPaidAgent(choice, token);
      setReceipt(null);
      if (result.ok) {
        setEditing(null);
        onSaved(result.state);
      } else {
        setError(result.message);
        if (result.loginRefused && (ownLogin(choice) || choice === "antigravity-business")) {
          setRefusal(result.loginRefused);
          setEditing(choice);
          // agy's login holds no project: only now (and only for exactly that answer) the row asks for one.
          if (choice === "antigravity-business") setNeedsProject(businessRefusalView(result.message, result.loginRefused) === "project-form");
        }
      }
    } catch {
      setError("The job agent could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  // Antigravity business: the project form shows only when agy's login holds no project (exactly that answer).
  const [needsProject, setNeedsProject] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem("login") as HTMLInputElement;
    const token = field.value.trim();
    field.value = "";
    if (token && editing && !ownLogin(editing) && event.currentTarget.dataset.agent === editing) void save(editing, token);
  };
  return (
    <>
      <div className="setting-row form-row market-paid-agent">
        <div className="setting-text">
          <label className="setting-title" htmlFor={id}>
            Agent for paid jobs
          </label>
          <p className="setting-desc">Changing agents stops the current paid job.</p>
          {firstCall !== undefined && (
            <p className="setting-desc">
              Each model call needs at least ${(firstCall / 100).toFixed(2)} left in this round.
              {choice === "pi-opencode-go" && " OpenCode applies your plan and any extra usage you enabled."}
            </p>
          )}
          {ready && ownKey && <p>{ownKey}</p>}
          {ready && unavailable && <p>{unavailable}</p>}
          {planOff && (
            <div>
              <p>{CODEX_PLAN_UNAVAILABLE}</p>
              {editing !== null && (
                <div className="setting-actions">
                  <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
          {!ready && editing && !planOff && <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>Cancel</button>}
          {ready && !planOff && state.choice !== "core" && ownLogin(state.choice) && !editing && !state.refused && <p>{OWN_LOGIN[state.choice].line}</p>}
          {/* Why the job room got no login the last time it asked, while that still applies (`loginLine`): never a silent refusal. */}
          {ready && !planOff && state.choice !== "core" && !editing && !state.refused && state.loginLine !== undefined && (
            <p className="market-paid-agent-login" role="status">{state.loginLine}</p>
          )}
          {ready && !planOff && state.choice !== "core" && ownLogin(state.choice) && !editing && state.refused && (
            // The login's own line when signing in cannot help (a keyring store, Claude Code's overflow); else plain words.
            <p>{state.refusedLine ?? notSignedInLine(state.choice, true)}</p>
          )}
          {ready && !planOff && editing && !unavailable && !needsProject &&
            (usesOwnCredential(state, editing) || savedChoice) && (
            <div>
              {ownLogin(editing) && refusal?.signIn && <p>{notSignedInLine(editing, false)}</p>}
              {editing === "codex-plan" && <p>{PLAN_CALL_LINE}</p>}
              <div className="setting-actions">
                {ownLogin(editing) && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void checkLogin(editing)}>Check again</button>}
                {(!ownLogin(editing) || receipt) && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void save(editing)}>Use</button>}
                <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>Cancel</button>
              </div>
            </div>
          )}
          {ready && state.choice !== "core" && !ownLogin(state.choice) && !ownKey && !editing && (
            <div className="setting-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (state.choice !== "core") setEditing(state.choice);
                }}
              >
                Replace login
              </button>
            </div>
          )}
        </div>
        <div className="setting-control">
          <select
            id={id}
            value={editing ?? state.choice}
            disabled={busy}
            onChange={(event) => {
              setError("");
              setRefusal(null);
              setReceipt(null);
              setNeedsProject(false);
              const choice = event.target.value;
              if (isPaidRoomAgent(choice)) {
                setEditing(choice);
                if (ownLogin(choice) && !paidJobsOff(choice) && !roomMissing(state, choice)) void checkLogin(choice);
              } else {
                setEditing(null);
                if (state.choice !== "core") void save("core");
              }
            }}
          >
            <option value="core">AgenC Core (API key)</option>
            <option value="claude-code" disabled={!state.available && !canGet("claude-code")}>
              Claude Code
            </option>
            <option value="codex-api" disabled={!state.codexAvailable && !canGet("codex")}>
              Codex (OpenAI API key)
            </option>
            <option
              value="codex-plan"
              disabled={(!state.codexAvailable && !canGet("codex")) || !state.chatgptConfigured}
            >
              {paidRoomAgents["codex-plan"]}
            </option>
            {state.profiles?.map((p) => (
              <option key={p.id} value={p.id}>
                {paidRoomAgents[p.id]}
              </option>
            ))}
            {state.choice !== "core" &&
              state.choice !== "claude-code" &&
              state.choice !== "codex-api" &&
              state.choice !== "codex-plan" &&
              !state.profiles?.some((p) => p.id === state.choice) && (
                <option value={state.choice} disabled>
                  {paidRoomAgents[state.choice]}
                </option>
              )}
          </select>
        </div>
        {/* The key form and what went wrong span the row, under the title, its description and the choice. */}
        {ready && editing && (!savedChoice || needsProject) && !ownLogin(editing) && (editing !== "antigravity-business" || needsProject) && !state.profiles?.some((p) => p.id === editing && (p.own || p.unavailable)) && (
          <form key={state.choice + ":" + paidAgentProviders[editing] + "/" + editing} data-agent={editing} onSubmit={submit} className="setting-form market-connection-form">
            <label htmlFor={`${id}-login`}>
              {editing === "antigravity-business" ? (
                "Enter your Google Cloud project ID. Paid jobs use your own Antigravity login on this computer. Your project pays for each call."
              ) : (
                "Enter " +
                {
                  "codex-api": "your OpenAI API key",
                  grok: "your xAI API key",
                  opencode: "your OpenCode API key",
                  "opencode-go": "your OpenCode Go plan key",
                  hermes: keyLabel ?? "your Nous Portal inference API key",
                  antigravity: "your Gemini API key",
                  "pi-anthropic": "your Anthropic API key",
                  "pi-openai": "your OpenAI API key",
                  "pi-opencode": "your OpenCode API key",
                  "pi-opencode-go": "your OpenCode Go plan key",
                }[editing] +
                "."
              )}{" "}
              Desktop keeps it outside the room.
            </label>
            <input
              id={`${id}-login`}
              name="login"
              type={editing === "antigravity-business" ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={8192}
              disabled={busy}
            />
            <div className="setting-form-actions">
              <button type="submit" className="btn-secondary" disabled={busy}>
                {editing === "antigravity-business" ? "Use my Antigravity login" : "Save login"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={cancel}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className="settings-feedback is-error">
            {error}
          </p>
        )}
      </div>
      {rows.map((image) => (
        <AgentImageRow
          key={image.group}
          image={image}
          inUse={inUse === image.group}
          busy={busy}
          onAction={(action) => void imageAction(action, image.id)}
        />
      ))}
    </>
  );
}
