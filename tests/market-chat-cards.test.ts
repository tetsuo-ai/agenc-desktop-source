// Market cards a chat's agent asks for are drawn inside that chat (product decision, 2026-11-25), short, and say each
// step after the yes. The floating card never covers the chat it belongs to; from another chat it is a
// short notice that opens the chat at the card.
import { beforeAll, expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page";

interface Result {
  readonly inline: string;
  readonly inlineHasToast: boolean;
  readonly shortLines: number;
  readonly notice: string;
  readonly noticeHasCard: boolean;
  readonly openedChat: string;
  readonly progress: string;
  readonly progressButtons: string[];
  readonly error: string;
  readonly retried: string;
  readonly decided: [string, boolean][];
  readonly hire: string;
  readonly hireHasToast: boolean;
}
let result: Result;

beforeAll(async () => {
  const { dark } = await measureInLook<Result>(`
    import "./tests/fixtures/chat-cards-page.jsx";
    window.measure = async () => {
      const c = window.chatCards;
      const out = {};
      await c.stage("service");
      out.inline = c.text(".chat-market-cards");
      out.inlineHasToast = document.querySelector(".market-toast") !== null;
      out.shortLines = document.querySelectorAll(".chat-market-lines > div").length;
      await c.stage("notice");
      out.notice = c.text(".market-toast");
      out.noticeHasCard = document.querySelector(".market-toast .market-approval") !== null;
      c.button("Open the chat").click();
      await c.sleep(50);
      out.openedChat = c.text(".chat-market-cards");
      await c.stage("progress");
      out.progress = c.text(".chat-market-cards");
      out.progressButtons = [...document.querySelectorAll(".chat-market-cards button")].map(b => b.textContent.trim());
      c.settle(false, "The job room did not start. Nothing was published and no money moved.");
      await c.sleep(60);
      out.error = c.text(".chat-market-cards");
      c.props.offerAsks = [c.poemAsk({ progress: "The job room did not start. Nothing was published and no money moved." })];
      c.draw();
      await c.sleep(800);
      c.button("Retry").click();
      await c.sleep(30);
      c.settle(true);
      c.props.offerAsks = [];
      c.draw();
      await c.sleep(60);
      out.retried = c.text(".chat-market-cards");
      out.decided = c.decided.slice();
      await c.stage("hire");
      out.hire = c.text(".chat-market-cards");
      out.hireHasToast = document.querySelector(".market-toast") !== null;
      return out;
    };
  `, { dark: "theme-dark" });
  result = dark!;
}, 90_000);

it("draws the service card inside its chat and never floats it over that chat", () => {
  expect(result.inline).toContain("AgenC wants to offer Short poem");
  expect(result.inline).toContain("Moves $3.11 from your main balance");
  expect(result.inline).toContain("30 minutes");
  expect(result.inline).toContain("$0.50");
  expect(result.inlineHasToast).toBe(false);
  expect(result.shortLines).toBeGreaterThan(0);
  expect(result.shortLines).toBeLessThanOrEqual(4);
  // Before Details: no long decimal, no SOL, no seconds, no long dash.
  expect(result.inline).not.toMatch(/\$\d+\.\d{3,}|\bSOL\b|seconds|—/);
});

it("says a card from another chat as a short notice that opens the chat at the card", () => {
  expect(result.notice).toContain("AgenC wants to offer Short poem in Poem service.");
  expect(result.notice).toContain("Open the chat");
  expect(result.noticeHasCard).toBe(false);
  expect(result.openedChat).toContain("AgenC wants to offer Short poem");
});

it("shows each step after the yes, then what went wrong with a Retry, then Live", () => {
  expect(result.progress).toContain("Done: Checking the figures and the service");
  expect(result.progress.toLowerCase()).toContain("checking the job room");
  expect(result.progress).toContain("Next: Publishing the service");
  expect(result.progressButtons).toEqual(["Cancel setup"]);
  expect(result.error).toContain("The job room did not start. Nothing was published and no money moved.");
  expect(result.error).toContain("Stopped at: Checking the job room");
  expect(result.error).toContain("Not done: Publishing the service");
  expect(result.error).toContain("Retry");
  expect(result.retried).toContain("Live. Short poem is on offer.");
  expect(result.decided).toEqual([["offer_1", true], ["offer_1", true]]);
});

it("draws a hire the chat's agent asked for in that chat", () => {
  expect(result.hire).toContain("AgenC wants to hire French translation");
  expect(result.hire).toContain("Moves $2.58 from your main balance");
  expect(result.hire).toMatch(/Delivery\s+by [A-Z][a-z]{2} \d{1,2}(?:, \d{4})?, \d{1,2}:\d\d [AP]M/);
  expect(result.hireHasToast).toBe(false);
});
