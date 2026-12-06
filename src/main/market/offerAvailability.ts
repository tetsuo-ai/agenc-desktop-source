import type { MarketEarningState, MarketNetwork, MarketOfferRoomSetup } from "../../shared/market.js";
import type { WalletOverview } from "../../vendor/agenc-wallet/types.js";

export interface OfferGoLive {
  readonly canGoLive: boolean;
  readonly note: string | null;
  /** What a Market approval can do on this computer before publishing. */
  readonly setup?: MarketOfferRoomSetup;
}

/**
 * Whether a service goes live only once this computer's job room is ready
 * (downloaded, self-tested, Take jobs on). Real money: always, when Market
 * knows the room. Practice money: whenever this computer has a room or can
 * download one, since its jobs then run in that room and every claim is
 * refused until it is ready (rt4 tester C: "Live" in 3 s with no room, then a
 * failed job every minute). A practice computer with no room to get keeps
 * running jobs without one, as before.
 */
export function roomGated(network: MarketNetwork, state?: MarketEarningState): state is MarketEarningState {
  if (state === undefined) return false;
  if (network === "mainnet") return true;
  return (state.environment === null || state.environment === "open") && (state.room.available || state.room.canDownload === true);
}

export function offerGoLive(earning: WalletOverview["earning"], network: MarketNetwork, state?: MarketEarningState): OfferGoLive {
  // Practice money with no way to run jobs (no Core) says so below, before any room is prepared.
  if (roomGated(network, state) && (network === "mainnet" || earning !== "off")) {
    const { room, environment, takeJobs } = state;
    if (!room.available && !room.canDownload) return { canGoLive: false, note: room.reason };
    if (environment === "off" || environment === "own-jobs") {
      return { canGoLive: false, note: "AGENC_MARKET_REAL_EARNING limits this computer's paid jobs. Remove that override and restart Desktop to offer this service to others." };
    }
    if (!room.available || (!takeJobs && environment === null) || (network === "mainnet" && earning !== "open")) {
      return {
        canGoLive: false, note: null,
        setup: { downloadBytes: room.available ? 0 : room.bytes, switchOn: environment === null && !takeJobs },
      };
    }
  }
  if (earning === "open") return { canGoLive: true, note: null };
  if (earning === "own-jobs") return {
    canGoLive: true,
    note: "For now this computer only does hires from the user's own agents. Anyone else who hires it gets their money back when nobody starts.",
  };
  return { canGoLive: false, note: network === "sandbox" ? "This computer cannot run jobs yet. It needs AgenC Core." : "Market could not check this computer's job room. Retry when Market is ready." };
}
