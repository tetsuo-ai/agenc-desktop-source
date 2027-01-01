import { useRef, useState, useSyncExternalStore } from "react";
import type { OutsideAgentView } from "../../../shared/outsideAgents.js";
import { isSelectableAuthProvider } from "../../../shared/providerAuth.js";
import type { ProviderStatusEntry } from "../../../shared/types.js";
import { CHOOSE_MODEL_LINE, LOCAL_MODEL_PROVIDERS, type ModelInventory } from "../modelChoice.js";
import { PROVIDER_CATALOG, type ProviderMeta } from "../providerCatalog.js";
import { cleanIpcError, grokSignInError, settingsCache, startGrokOauthLogin, subscribeGrokOauthProgress } from "../settingsData.js";
import { ensureZeroDataRetentionDefault } from "../zeroDataRetentionDefault.js";
import { AgentMark, CustomAgentGlyph, type ChatAgent } from "./AgentPicker.js";
import { GrokOauthProgressNotice } from "./GrokOauthProgress.js";
import { ChatDialog } from "./ModalOverlay.js";
import { TermsLink } from "./TermsLink.js";
import { withheldKeyWords } from "./ProviderKeyNotice.js";
import { ApiKeyIcon, LocalModelIcon } from "./WelcomeCardIcons.js";

interface ChoiceModel { readonly provider: string; readonly model: string; readonly label: string }
type Page = "agent" | "key" | "x" | "local";

export function ModelChoice({ agents, agentsLoading, localModels, onRefreshLocal, status, connectedModels, onPick, onCloudModel, onClose, routine, session, needsModel, welcome }: {
  readonly agents: readonly OutsideAgentView[];
  readonly agentsLoading: boolean;
  readonly localModels: ModelInventory | null;
  readonly onRefreshLocal: () => void;
  readonly status: readonly ProviderStatusEntry[];
  readonly connectedModels: readonly ChoiceModel[];
  readonly onPick: (agent: ChatAgent, provider?: string, model?: string) => void;
  readonly onCloudModel: (provider: string, method: "key" | "x") => Promise<string>;
  readonly onClose: () => void;
  readonly routine: boolean;
  readonly session: boolean;
  readonly needsModel: boolean;
  /** The first page of a new installation: our Terms stand beside the way out. */
  readonly welcome: boolean;
}) {
  const [page, setPage] = useState<Page | null>(null);
  const [provider, setProvider] = useState<(ProviderMeta & { envVar: string }) | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const cloudAttempt = useRef(0);
  const password = useRef<HTMLInputElement>(null);
  const grokProgress = useSyncExternalStore(subscribeGrokOauthProgress, () => settingsCache.grokProgress);
  const local = LOCAL_MODEL_PROVIDERS.flatMap(entry =>
    (localModels?.[entry.id] ?? []).map(model => ({ provider: entry.id, model, label: `${entry.name} · ${model}` })));
  const cloud = PROVIDER_CATALOG.flatMap(meta => {
    const envVar = status.find(entry => entry.provider === meta.id)?.keyEnvVar ?? meta.envVar;
    return meta.kind === "cloud" && envVar ? [{ ...meta, envVar }] : [];
  });
  const chooseCloud = async (id: string, method: "key" | "x", key?: { envVar: string; value: string }): Promise<void> => {
    if (busyRef.current) return;
    const attempt = ++cloudAttempt.current;
    const current = () => attempt === cloudAttempt.current;
    busyRef.current = true;
    setBusy(true);
    setProblem("");
    let failed = key ? "Could not set up this provider. Try again." : "Could not sign in with X. Try again.";
    try {
      // Why a key could not be saved says what to do about it.
      if (key) await window.agenc.setProviderKey(key.envVar, key.value).catch((error: unknown) => { failed = cleanIpcError(error) || failed; throw error; });
      else if (!await window.agenc.grokOauthStatus() && current()) {
        await startGrokOauthLogin().catch((error: unknown) => {
          failed = grokSignInError(error);
          throw error;
        });
      }
      if (!current()) return;
      if (isSelectableAuthProvider(id)) await window.agenc.setProviderAuthMode(id, method === "x" ? "oauth" : "api-key");
      if (key) await ensureZeroDataRetentionDefault(id, window.agenc).catch(() => null);
      if (!current()) return;
      const model = await onCloudModel(id, method);
      if (!current()) return;
      if (!model) {
        // The computer's own settings can point the provider to another server. Then the saved key stays unused, and why is worth more than "no models".
        const held = key && (await window.agenc.withheldProviderKeys().catch(() => [])).find(entry => entry.key === key.envVar);
        if (current()) setProblem(held ? withheldKeyWords(held).detail : "No models are available for this provider.");
        return;
      }
      onPick("agenc", id, model);
    } catch {
      if (current()) setProblem(failed);
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };
  const leaveCloud = (): void => {
    cloudAttempt.current++;
    busyRef.current = false;
    setBusy(false);
    setProblem("");
  };
  const close = (): void => {
    leaveCloud();
    onClose();
  };
  const showModels = (models: readonly ChoiceModel[]) => (
    <div className="model-choice-rows">
      {models.map(entry => <button type="button" className="btn-secondary" key={JSON.stringify([entry.provider, entry.model])}
        onClick={() => onPick("agenc", entry.provider, entry.model)}>{entry.label}</button>)}
    </div>
  );

  return (
    <ChatDialog label="Choose a model" className="model-choice-dialog" onClose={close}>
      <div className="model-choice-body" onClick={event => event.stopPropagation()}>
        <h2>Choose a model</h2>
        {needsModel && page === null && <p role="status">{CHOOSE_MODEL_LINE}</p>}
        {page === null ? <>
          {routine && <p>Routines use AgenC models.</p>}
          <div className="model-choice-cards">
            {!routine && !session && <button className="model-choice-card" type="button" onClick={() => setPage("agent")}>
              <CustomAgentGlyph /><strong>Use a coding agent</strong><span>Use an agent on this computer.</span>
            </button>}
            <button className="model-choice-card" type="button" onClick={() => setPage("key")}>
              <ApiKeyIcon /><strong>Add an API key</strong><span>Connect a model provider.</span>
            </button>
            <button className="model-choice-card" type="button" onClick={() => setPage("x")}>
              <span className="model-choice-x" aria-hidden="true">X</span><strong>Sign in with X</strong><span>Use Grok with your X account.</span>
            </button>
            <button className="model-choice-card" type="button" onClick={() => setPage("local")}>
              <LocalModelIcon /><strong>Use a local model</strong><span>Use Ollama or LM Studio.</span>
            </button>
          </div>
          {connectedModels.length > 0 && <><h3>Connected models</h3>{showModels(connectedModels)}</>}
        </> : page === "agent" ? (
          <div className="model-choice-rows">
            {agents.map(agent => <button type="button" className="btn-secondary" key={agent.id} onClick={() => onPick(agent.id)}>
              <AgentMark agent={agent.id} />{agent.label}
            </button>)}
            {agents.length === 0 && <p>{agentsLoading ? "Looking for coding agents." : "No coding agents are available."}</p>}
          </div>
        ) : page === "local" ? (
          local.length > 0 ? showModels(local) : <>
            <p>{localModels === null ? "Looking for local models." : "No local models found. Start Ollama or LM Studio."}</p>
            {localModels !== null && <button type="button" className="btn-secondary" onClick={onRefreshLocal}>Try again</button>}
          </>
        ) : page === "x" ? (
          <>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void chooseCloud("grok", "x")}>
              {busy ? "Waiting for X sign-in." : "Sign in with X"}
            </button>
            {grokProgress !== null && <GrokOauthProgressNotice progress={grokProgress} />}
          </>
        ) : provider === null ? (
          <div className="model-choice-rows">{cloud.map(entry => <button type="button" className="btn-secondary" key={entry.id}
            onClick={() => setProvider(entry)}>{entry.name}</button>)}</div>
        ) : (
          <form className="model-choice-key" onSubmit={event => {
            event.preventDefault();
            const value = password.current?.value.trim();
            if (value) void chooseCloud(provider.id, "key", { envVar: provider.envVar, value });
          }}>
            <label>{provider.name} API key<input autoFocus ref={password} type="password" autoComplete="off" disabled={busy} required /></label>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving key." : "Save and use"}</button>
          </form>
        )}
        {problem && <p role="alert">{problem}</p>}
        <div className="model-choice-actions">
          {welcome && <p className="model-choice-terms">By continuing you agree to the <TermsLink />.</p>}
          {page !== null && <button type="button" className="btn-secondary" onClick={() => {
            leaveCloud();
            if (provider) setProvider(null);
            else setPage(null);
          }}>Back</button>}
          <button type="button" className="btn-secondary" onClick={close}>Skip for now</button>
        </div>
      </div>
    </ChatDialog>
  );
}
