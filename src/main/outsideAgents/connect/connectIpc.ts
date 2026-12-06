/**
 * The Market panel's requests for "Connect your agent": the list, Connect,
 * Disconnect and Put it back (after Desktop changed a settings file itself). Main frame only, like the rest of Market. With the switch
 * off the list says so and Connect refuses.
 */
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { MarketConnectionsState, MarketConnectResult } from "../../../shared/outsideAgents.js";
import type { MarketConnections } from "./marketConnections.js";

export const MARKET_CONNECTIONS_CHANNEL = "agenc:marketConnections";
export const MARKET_CONNECT_CHANNEL = "agenc:marketConnect";
export const MARKET_DISCONNECT_CHANNEL = "agenc:marketDisconnect";
export const MARKET_CONNECT_UNDO_CHANNEL = "agenc:marketConnectUndo";

export function registerMarketConnectIpc(connections: MarketConnections | null, trusted: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle("agenc:marketPair", (event, input) => {
    if (!connections || !trusted(event) || event.senderFrame !== event.sender.mainFrame) throw new Error("Open Market to pair a client.");
    return connections.pair(input);
  });
  const off: MarketConnectResult = { ok: false, message: "Your own agents are switched off." };
  ipcMain.handle(MARKET_CONNECTIONS_CHANNEL, async (event): Promise<MarketConnectionsState> =>
    connections === null || !trusted(event) ? { enabled: false, agents: [] } : connections.state());
  ipcMain.handle(MARKET_CONNECT_CHANNEL, async (event, agent: unknown): Promise<MarketConnectResult> =>
    connections === null || !trusted(event) ? off : connections.connect(agent));
  ipcMain.handle(MARKET_DISCONNECT_CHANNEL, async (event, agent: unknown): Promise<MarketConnectResult> =>
    connections === null || !trusted(event) ? off : connections.disconnect(agent));
  ipcMain.handle(MARKET_CONNECT_UNDO_CHANNEL, async (event, agent: unknown): Promise<MarketConnectResult> =>
    connections === null || !trusted(event) ? off : connections.undo(agent));
}
