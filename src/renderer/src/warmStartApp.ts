/**
 * The app's own warm-up (`warmStart.ts`), wired to the native bridge. Started
 * once from the renderer's entry, after the first render.
 */
import type { MarketHostState } from "../../shared/market.js";
import { warmMarketPanel } from "./market.js";
import { recallServices, warmServices } from "./components/market/useServices.js";
import { warmPluginCatalog } from "./components/plugins/PluginsSurface.js";
import { afterPaint, waitForMarketReady, warmStart, whenIdle } from "./warmStart.js";

/** On a first launch Core may still be setting up: the catalog is tried again a few times, far apart. */
const PLUGIN_TRIES = 5;
const PLUGIN_RETRY_MS = 30_000;

let started = false;

export function startWarmUp(): void {
  const agenc = (typeof window === "undefined" ? undefined : window.agenc) as
    | (typeof window.agenc & { marketWarm?: () => Promise<MarketHostState> })
    | undefined;
  // A remote view and the plain-browser preview have no Market to warm.
  if (started || typeof agenc?.marketWarm !== "function") return;
  started = true;
  const marketWarm = agenc.marketWarm;
  // What Hire showed last time is there before anything is asked of the network.
  void recallServices("mainnet");
  let pluginTries = 0;
  const warmPlugins = async (): Promise<boolean> => {
    pluginTries += 1;
    if (await warmPluginCatalog()) return true;
    if (pluginTries < PLUGIN_TRIES) {
      setTimeout(() => {
        if (navigator.onLine) void whenIdle().then(warmPlugins);
      }, PLUGIN_RETRY_MS);
    }
    return false;
  };
  void warmStart({
    painted: afterPaint,
    idle: () => whenIdle(),
    online: () => navigator.onLine,
    startMarket: () => marketWarm(),
    marketReady: (state) => waitForMarketReady(state, (listener) => agenc.onMarketState(listener)),
    warmPlugins,
    warmHire: (network) => warmServices(network),
    warmPanel: (state) => warmMarketPanel(state),
  });
}
