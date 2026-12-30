import { describe, expect, it } from "vitest";
import { isReservedName } from "./reserved.js";

describe("Reserved Messages names", () => {
  it.each([
    "", "_-_", "newA_GEN-Cuser", "mySu-p_PoRt42", "Help", "AD_MIN", "team",
    "official", "wal-let", "Market", "Tetsuo", "Signer_less",
  ])("reserves %j after folding case and separators", (name) => {
    expect(isReservedName(name)).toBe(true);
  });

  it.each(["Alex_2", "helpful", "team_7", "myMarket", "walletbook", "admin2"])(
    "allows %j outside the exact reserved words", (name) => {
      expect(isReservedName(name)).toBe(false);
    },
  );
});
