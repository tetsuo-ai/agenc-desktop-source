import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import type { BotContext } from "../contract.js";

/** Only share a read within one bot. The status reporter also needs the service list. */
export const lastBalance = new WeakMap<BotContext, { at: number; view?: WalletOverview; reading?: Promise<WalletOverview | null | undefined> }>();
/** The balance that a status reads right now, for as long as the status itself waits for it. Who needs it only to explain something asks for no second one beside it. */
export const balanceOnItsWay = (ctx: BotContext): Promise<WalletOverview | null | undefined> | undefined => lastBalance.get(ctx)?.reading;
