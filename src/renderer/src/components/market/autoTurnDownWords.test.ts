import { describe, expect, it } from "vitest";
import { autoTurnedDownText, UNREADABLE_TURNED_DOWN, withAutoTurnedDownWords } from "../../../../shared/deliveryUnread.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { jobStatusText } from "./turnDown.js";

const WALLET = "You turned this down. The time to dispute it ends in 3 days. If nobody disputes it, the price comes back then.";
const read = (turnedDown: boolean) => ({ state: "unreadable" as const, checkedAt: 1, autoTurnDown: true, turnedDown });
const job = (turnedDown: boolean | null, statusText = WALLET) =>
  ({ id: "job_1", role: "buying", status: "in_review", statusText, title: "Tips", price: { lamports: "1", usdCents: 20 }, kind: "service",
    ...(turnedDown === null ? {} : { deliveryRead: read(turnedDown) }) }) as unknown as JobView;

describe("a job Market turned down by itself (0.1.29)", () => {
  it("says Market did it and keeps the rest of the line", () => {
    expect(autoTurnedDownText(job(true), WALLET)).toBe(`${UNREADABLE_TURNED_DOWN} The time to dispute it ends in 3 days. If nobody disputes it, the price comes back then.`);
  });
  it("leaves the person's own turn-down and other lines alone", () => {
    expect(autoTurnedDownText(job(false), WALLET)).toBe(WALLET);
    expect(autoTurnedDownText(job(null), WALLET)).toBe(WALLET);
    expect(autoTurnedDownText(job(true), "The delivery is being reviewed.")).toBe("The delivery is being reviewed.");
  });
  it("fixes a job, a list and a get answer from the wallet", () => {
    const fixed = (j: unknown) => (j as { statusText: string }).statusText;
    expect(fixed(withAutoTurnedDownWords(job(true)))).toMatch(/^This delivery could not be read, so Market turned it down for you/u);
    const list = withAutoTurnedDownWords({ jobs: [job(true), job(false)] }) as { jobs: unknown[] };
    expect(fixed(list.jobs[0])).toContain("Market turned it down for you");
    expect(fixed(list.jobs[1])).toBe(WALLET);
    expect(fixed((withAutoTurnedDownWords({ job: job(true) }) as { job: unknown }).job)).toContain("Market turned it down for you");
    expect(withAutoTurnedDownWords(null)).toBeNull();
  });
  it("the renderer's line says it too, including the on-hold line", () => {
    expect(jobStatusText(job(true))).toMatch(/^This delivery could not be read, so Market turned it down for you before it was paid\. The time to dispute/u);
    expect(jobStatusText(job(false))).toBe(WALLET);
    const held = { ...job(true, "You turned this down. If the provider does not dispute it in time, the price comes back."), turnDown: { disputable: false } } as unknown as JobView;
    expect(jobStatusText(held)).not.toContain("You turned this down");
  });
});
