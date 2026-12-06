// Money review items 3 and 4, in a real render. A hire card in the chat draws the request as the wallet
// has it now: Refresh quote keeps its id and SOL price but brings new dollars, fees and expiry, and the
// card must show those and let the yes back once the old expiry passed. A service change Market cannot
// price reads "Cost unavailable" in the chat as it does in Market, never an enabled "Offer it".
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Result {
  readonly before: string;
  readonly beforeApproveDisabled: boolean;
  readonly after: string;
  readonly afterApproveDisabled: boolean;
  readonly unpriced: string;
  readonly unpricedDisabled: boolean;
}
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import "./tests/fixtures/chat-cards-page.jsx";
    window.measure = async () => {
      const c = window.chatCards;
      const out = {};
      const usd = (dollars, lamports) => ({ lamports, usdCents: Math.round(dollars * 100) });
      await c.stage("hire");
      // The quote the card first drew has lapsed.
      c.props.approvals = [{ ...c.props.approvals[0], expiresAt: Date.now() - 1000 }];
      c.draw();
      await c.sleep(100);
      const approve = () => [...document.querySelectorAll(".chat-market-cards button")].find((b) => b.textContent.trim() === "Approve");
      out.before = c.text(".chat-market-cards");
      out.beforeApproveDisabled = approve()?.disabled ?? null;
      // Refresh quote: same id, same SOL, new dollars, fees and expiry.
      const old = c.props.approvals[0];
      c.props.approvals = [{ ...old, price: usd(3.1, old.price.lamports), fees: usd(0.02, old.fees.lamports),
        deposits: usd(0.1, old.deposits.lamports), fromMain: usd(3.2, old.fromMain.lamports), expiresAt: Date.now() + 600000 }];
      c.draw();
      await c.sleep(300);
      out.after = c.text(".chat-market-cards");
      out.afterApproveDisabled = approve()?.disabled ?? null;
      await c.stage("none");
      c.props.offerAsks = [c.poemAsk({ funding: null, charged: true, cost: null, quote: undefined })];
      c.draw();
      await c.sleep(300);
      out.unpriced = c.text(".chat-market-cards");
      const yes = [...document.querySelectorAll(".chat-market-cards button")].find((b) => b.className.includes("market-button-primary"));
      out.unpricedDisabled = yes?.disabled ?? null;
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 90_000);

it("draws a refreshed hire quote's new dollars and expiry, not the first ones", () => {
  expect(result.before).toContain("Moves $2.58 from your main balance");
  expect(result.beforeApproveDisabled).toBe(true);
  expect(result.after).toContain("Moves $3.20 from your main balance");
  expect(result.after).not.toContain("$2.58");
  expect(result.afterApproveDisabled).toBe(false);
});

it("says Cost unavailable for a charged change with no price, as Market does", () => {
  expect(result.unpriced).toContain("Cost unavailable");
  expect(result.unpriced).not.toContain("Offer it");
  expect(result.unpricedDisabled).toBe(true);
});
