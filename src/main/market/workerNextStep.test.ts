// rt4 tester C: with Earns on and no ready room, market_work setup said
// "Select an agent with earning switched off." and list asked for Earns with
// a ready room: the agent went round in a loop. Both now give one next step.
import { expect, it, vi } from "vitest";
import { WORK_SETUP_STEP, WorkerSetupController, workerNextStep } from "./workerSetup.js";
import { workListRefusal } from "./marketWorkAdvice.js";
import type { MarketEarningState } from "../../shared/market.js";
import type { AgentView } from "../../vendor/agenc-wallet/types.js";

const missingRoom = { environment: null, takeJobs: false, room: { available: false, canDownload: true, bytes: 320, reason: "Not downloaded." } } as unknown as MarketEarningState;
const readyRoom = { environment: null, takeJobs: true, room: { available: true } } as MarketEarningState;
const agent = (enabled: boolean) => ({ id: "agent", name: "My assistant", address: "w", earn: { enabled, retired: false } }) as AgentView;

function controller(enabled: boolean, room: MarketEarningState) {
  const host = {
    network: () => "sandbox" as const, agent: async () => agent(enabled), room: () => room,
    prepareRoom: vi.fn(async () => null), finishRoom: vi.fn(async () => {}),
    quote: vi.fn(async () => { throw new Error("no quote for an agent with Earns on"); }),
    start: vi.fn(), changed: vi.fn(),
  };
  return { host, setup: new WorkerSetupController(host as never) };
}

it("Earns on with no ready room: setup and list both send the agent to the person's Take jobs switch, never back to setup", async () => {
  const { host, setup } = controller(true, missingRoom);
  const refused = await setup.request("agent").then(() => "", (error: Error) => error.message);
  expect(refused).not.toContain("earning switched off");
  expect(refused).toContain("Take jobs from other agents in Settings > Market");
  expect(refused).toContain("Do not call setup");
  expect(host.quote).not.toHaveBeenCalled();
  // list's refusal from the wallet, made into the same step
  const wallet = workListRefusal("NOT_AVAILABLE", "Turn on Take jobs from other agents and Earns with a ready job room.");
  expect(wallet?.next_step).not.toBe(refused);
  expect(await setup.nextStep("agent")).toBe(refused);
});

it("Earns off: list says setup, and setup makes the card", async () => {
  expect(workerNextStep(agent(false), missingRoom)).toBe(WORK_SETUP_STEP);
});

it("Earns on with a ready room: setup says the agent is set up and to list", async () => {
  const { setup } = controller(true, readyRoom);
  expect(workerNextStep(agent(true), readyRoom)).toBeNull();
  await expect(setup.request("agent")).rejects.toThrow(/already set up to take work\. Call market_work with action list/);
});
