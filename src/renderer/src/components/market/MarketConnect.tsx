import { PairedClients } from "./PairedClients.js";
/**
 * "Connect your agent": the person's own coding agent (Claude Code, Codex, Grok
 * Build, Antigravity CLI, Gemini CLI, OpenCode, Pi, Hermes Agent) keeps working
 * in its own app and uses Market through AgenC Desktop. Connect names the agent
 * and the scope of the change. A connected agent has its own budget and asks
 * every time until the person gives it one. Shown only when the switch is on.
 */
import { useCallback, useEffect, useState } from "react";
import type { ConnectAgentId, MarketConnectionView, MarketConnectionsState } from "../../../../shared/outsideAgents.js";
import { OUTSIDE_AGENT_SCOPE_PREFIX, type MarketPlace, type MarketPlaceUse } from "../../../../shared/market.js";
import type { AgentView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { timeAgo, type MarketData } from "../../market.js";

export interface MarketConnectionsApi {
  readonly agents: readonly MarketConnectionView[];
  /** Clients paired by hand with an earlier AgenC Desktop that may no longer start, by connection id. */
  readonly earlierPairs?: readonly string[];
  readonly busy: boolean;
  readonly error: string | null;
  connect(agent: ConnectAgentId): Promise<boolean>;
  disconnect(agent: ConnectAgentId): Promise<boolean>;
  /** Put back the settings file Desktop changed on Disconnect (only offered when `undoSentence` is set). */
  undo(agent: ConnectAgentId): Promise<boolean>;
}

const TERMS_URL = "https://agenc.ag/terms";
const OFF: MarketConnectionsState = { enabled: false, agents: [] };

/** The list from the main process, or null when the switch is off (or in a preview without it). */
export function useMarketConnections(onChanged: () => void): MarketConnectionsApi | null {
  const [state, setState] = useState<MarketConnectionsState>(OFF);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const api = typeof window !== "undefined" ? window.agenc : undefined;
  const supported = typeof api?.marketConnections === "function";
  const load = useCallback(() => {
    if (!supported) return;
    void api!.marketConnections().then(setState, () => setState(OFF));
  }, [api, supported]);
  useEffect(() => {
    load();
    if (!supported || typeof api!.onMarketConnectionsChanged !== "function") return undefined;
    return api!.onMarketConnectionsChanged(load);
  }, [api, load, supported]);
  // "Used 2 minutes ago" stays true while the panel is open.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!supported || !state.enabled) return null;
  const change = async (run: () => ReturnType<NonNullable<typeof api>["marketConnect"]>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const result = await run();
      if (result.ok) setState(result.state);
      else setError(result.message);
      load();
      onChanged();
      return result.ok;
    } catch {
      setError("That did not work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    agents: state.agents,
    ...(state.earlierPairs === undefined ? {} : { earlierPairs: state.earlierPairs }),
    busy,
    error,
    connect: (agent) => change(() => api!.marketConnect(agent)),
    disconnect: (agent) => change(() => api!.marketDisconnect(agent)),
    undo: (agent) => change(() => api!.marketConnectUndo(agent)),
  };
}

/** The connection a wallet agent stands for, when it is one of the person's own agents. */
export function connectionFor(api: MarketConnectionsApi | null, scope: string | null): MarketConnectionView | null {
  if (api === null || scope === null || !scope.startsWith(OUTSIDE_AGENT_SCOPE_PREFIX)) return null;
  const id = scope.slice(OUTSIDE_AGENT_SCOPE_PREFIX.length);
  return api.agents.find((agent) => agent.id === id) ?? null;
}

/** The chip on a connected agent's line: where it is used and when it last was. */
export function connectedWhere(view: MarketConnectionView): string {
  return view.lastUsedAt === null ? `in ${view.label}, not used yet` : `in ${view.label}, used ${timeAgo(view.lastUsedAt)}`;
}

/** A place in plain words: a chat in this app, a terminal tab this app opened, or the agent's own app. */
function placeWords(place: MarketPlace, app: string): string {
  return place === "chat" ? "in a chat" : place === "terminal" ? "in a terminal tab" : `in ${app}`;
}

/**
 * Whether the wallet shows that this agent used this money: anything it spent,
 * earned or holds in a job, or a job or a hire waiting for a yes of its own.
 * The note of where an agent used Market starts with the build that keeps it,
 * so an agent used before has no note: only the wallet says it was used.
 */
export function walletShowsUse(agent: AgentView, data: Pick<MarketData, "buying" | "working" | "approvals">): boolean {
  const some = (amount: Money): boolean => BigInt(amount.lamports) > 0n;
  return some(agent.spent) || some(agent.earned) || some(agent.held)
    || [...data.buying, ...data.working, ...data.approvals].some((entry) => entry.agentId === agent.id);
}

/**
 * The chip on the line of an agent made for one of the person's own coding
 * agents: where it last used Market with this money (a chat here, a terminal
 * tab, or its own app) and when. Its own app no longer counts once it is
 * disconnected. With no use noted for this money, what Connect knows, without
 * its time: Connect keeps one time for both kinds of money, and every use
 * from the agent's own app is noted with its money, so a time Connect has
 * here was the other money's. "Not used yet" only when the wallet shows no
 * use either (`walletUse`). Without Connect, nothing: nothing says where.
 */
export function outsideWhere(name: string, used: MarketPlaceUse | null, view: MarketConnectionView | null, walletUse: boolean, now: number = Date.now()): string | null {
  const disconnected = view !== null && !view.connected;
  if (used !== null && !(used.place === "app" && disconnected)) {
    return `${placeWords(used.place, view?.label ?? name)}, used ${timeAgo(used.at, now)}`;
  }
  if (view === null) return null;
  if (disconnected) return "not connected";
  return view.lastUsedAt === null && !walletUse ? connectedWhere(view) : `in ${view.label}`;
}

/** Choose an agent and confirm adding Market to its user tools. */
export function ConnectChoices({ api, onDone }: { readonly api: MarketConnectionsApi; readonly onDone: () => void }) {
  const [picked, setPicked] = useState<ConnectAgentId | null>(null);
  const first = !api.earlierPairs?.length && !api.agents.some(agent =>
    agent.connected || agent.reconnectReason || agent.undoSentence || agent.lastUsedAt !== null);
  const open = api.agents.filter((agent) => !agent.connected);
  const chosen = open.find((agent) => agent.id === picked && agent.installed && agent.cannotConnect === null) ?? null;
  return (
    <div className="market-connect" aria-labelledby="market-connect-title">
      <strong id="market-connect-title">Connect your agent</strong>
      <PairedClients earlier={api.earlierPairs} />
      {open.length === 0 ? (
        <span className="market-muted">All agents connected</span>
      ) : (
        <div className="market-inline">
          {open.map((agent) => (
            <button key={agent.id} type="button" className="market-button" aria-pressed={picked === agent.id}
              disabled={api.busy || !agent.installed || agent.cannotConnect !== null}
              title={!agent.installed ? `${agent.label} is not installed on this computer` : agent.cannotConnect ?? undefined}
              onClick={() => setPicked(agent.id)}>
              {agent.label}
              {!agent.installed && <span className="market-muted"> (not installed)</span>}
              {agent.installed && agent.cannotConnect !== null && <span className="market-muted"> (unavailable)</span>}
              {agent.installed && agent.cannotConnect === null && agent.reconnectReason && <span className="market-muted"> (connect again)</span>}
            </button>
          ))}
        </div>
      )}
      {/* A connection an earlier AgenC Desktop made (0.1.15) is kept and says why it needs Connect again. */}
      {open.filter((agent) => agent.reconnectReason).map((agent) => (
        <small key={agent.id} className="market-muted">{agent.label}: {agent.reconnectReason}</small>
      ))}
      {chosen !== null && (
        <div className="market-connect-confirm">
          <span>Give {chosen.label} read-only Market access for this user.</span>
          {first && <span className="market-muted market-terms">
            By connecting you agree to the <a href={TERMS_URL} onClick={event => {
              event.preventDefault();
              void window.agenc.openExternal(TERMS_URL);
            }}>Terms</a> and confirm that you are 18 or older.
          </span>}
          <div className="market-inline">
            <button type="button" className="market-button market-button-primary" disabled={api.busy} title={chosen.connectSentence}
              onClick={() => void api.connect(chosen.id).then((ok) => { if (ok) { setPicked(null); onDone(); } })}>
              {api.busy ? "Connecting…" : "Connect"}
            </button>
            <button type="button" className="market-button" disabled={api.busy} onClick={() => setPicked(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {api.error !== null && <p className="market-error" role="alert">{api.error}</p>}
    </div>
  );
}

/** Behind "More" on a connected agent's line: its connection, and Disconnect (or Connect again). */
export function ConnectionSetting({ api, view }: { readonly api: MarketConnectionsApi; readonly view: MarketConnectionView }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="market-setting">
      <div>
        <span>Its connection</span>
        <small>
          {view.connected
            ? `${view.label} uses Market through AgenC Desktop, as this agent. Hires above its budget wait for you here. It does not take paid jobs.`
            : `${view.label} is not connected. ${view.connectSentence}`}
        </small>
        {view.connected && view.note !== null && <small>{view.note}</small>}
        {asking && <small>{view.disconnectSentence}</small>}
        {!view.connected && view.undoSentence !== null && <small>{view.undoSentence}</small>}
        {!view.connected && view.reconnectReason && <small>{view.reconnectReason}</small>}
        {api.error !== null && <small className="market-error" role="alert">{api.error}</small>}
      </div>
      <div className="market-inline">
        {view.connected ? (
          asking ? (
            <>
              <button type="button" className="market-button market-button-primary" disabled={api.busy}
                onClick={() => void api.disconnect(view.id).then(() => setAsking(false))}>
                {api.busy ? "Disconnecting…" : "Yes, disconnect"}
              </button>
              <button type="button" className="market-button" disabled={api.busy} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="market-button" disabled={api.busy} onClick={() => setAsking(true)}>
              Disconnect
            </button>
          )
        ) : (
          <>
            {view.undoSentence !== null && (
              <button type="button" className="market-button" disabled={api.busy} onClick={() => void api.undo(view.id)}>
                Put it back
              </button>
            )}
            <button type="button" className="market-button" disabled={api.busy || !view.installed || view.cannotConnect !== null}
              onClick={() => void api.connect(view.id)}>
              {api.busy ? "Connecting…" : "Connect again"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
