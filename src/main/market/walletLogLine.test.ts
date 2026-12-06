import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { walletLogLine } from "./walletLogLine.js";

const LINE = "earn agent_vxngudyhwgwn: cannot fund 5LPoh7Xb4mQ2nR8sT1vW6yZ3aC9dE5fG7hJ2kL4mN6pQ: insufficient funds: wallet ZZbfQ9Hc2b8yT7nW3dR5kLmP4xVsA1eJ6uGfN8oYqXiC holds 2879600 lamports but the claim through submission needs at least 11094720 lamports: claim rent 2303760 + submission rent 2790960 + claim deposit 5000000 (back on delivery) + fee headroom 1000000. Fund ZZbfQ9Hc2b8yT7nW3dR5kLmP4xVsA1eJ6uGfN8oYqXiC with at least 8215120 more lamports and retry.";

describe("a wallet line in the app log", () => {
  it("keeps the whole cannot-fund sentence (rt6-a cut it at \"Fund \")", () => {
    expect(walletLogLine(LINE)).toBe(`market: ${LINE}`);
    // A longer shortfall (a seller with a stake and listings to fund) still ends with what to add.
    const longer = LINE.replace("fee headroom 1000000.", "listing rent 1000000 + safety check rent 1000000 + stake 10000000 + registration rent 2000000 + first claim record rent 1500000 + fee headroom 1000000.");
    expect(longer.length).toBeGreaterThan(500);
    expect(walletLogLine(longer)).toBe(`market: ${longer}`);
  });

  it("is still bounded", () => {
    expect(walletLogLine("x".repeat(10_000)).length).toBeLessThan(1600);
  });

  it("is how the host logs the service's lines, after the connection is taken out", () => {
    const source = readFileSync(new URL("./marketHost.ts", import.meta.url), "utf8");
    expect(source).toContain('const safe = rpcUrl !== null ? line.split(rpcUrl).join("[solana connection]") : line;');
    expect(source).toContain("this.#deps.log(walletLogLine(safe));");
  });
});
