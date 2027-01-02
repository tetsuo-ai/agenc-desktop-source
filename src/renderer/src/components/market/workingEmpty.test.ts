import { describe, expect, it } from "vitest";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { workingEmptyWords } from "./workingEmpty.js";

type Agent = Pick<AgentView, "name" | "earn">;
const on = (name: string, needsMoney?: string): Agent =>
  ({ name, earn: { enabled: true, ...(needsMoney === undefined ? {} : { needsMoney: { text: needsMoney } }) } }) as unknown as Agent;
const off = (name: string): Agent => ({ name, earn: { enabled: false } }) as unknown as Agent;

const NONE = "Nothing yet. Switch on Earns for an agent on Home, and the jobs it does show up here.";

describe("workingEmptyWords: the empty Working on message", () => {
  it("asks to switch on Earns when there are no agents", () => {
    expect(workingEmptyWords([])).toBe(NONE);
  });

  it("asks to switch on Earns when zero agents have it enabled", () => {
    expect(workingEmptyWords([off("Alpha"), off("Beta")])).toBe(NONE);
  });

  it("names the one enabled agent", () => {
    expect(workingEmptyWords([on("Alpha")])).toBe("Nothing taken yet. Earns is on for Alpha: a job it takes shows up here.");
  });

  it("names several enabled agents, joined with commas and and", () => {
    expect(workingEmptyWords([on("Alpha"), on("Beta")])).toBe("Nothing taken yet. Earns is on for Alpha and Beta: a job they take shows up here.");
    expect(workingEmptyWords([on("Alpha"), on("Beta"), on("Gamma")])).toBe(
      "Nothing taken yet. Earns is on for Alpha, Beta and Gamma: a job they take shows up here.",
    );
  });

  it("keeps disabled names out", () => {
    const one = workingEmptyWords([off("Hidden"), on("Alpha"), off("Gone")]);
    expect(one).toBe("Nothing taken yet. Earns is on for Alpha: a job it takes shows up here.");
    expect(one).not.toContain("Hidden");
    expect(one).not.toContain("Gone");
    const two = workingEmptyWords([on("Alpha"), off("Hidden"), on("Beta")]);
    expect(two).toBe("Nothing taken yet. Earns is on for Alpha and Beta: a job they take shows up here.");
    expect(two).not.toContain("Hidden");
  });

  it("lets a needsMoney explanation take precedence over the names", () => {
    const why = "Sea haiku cannot take jobs: Alpha needs $0.83 more.";
    expect(workingEmptyWords([on("Alpha", why)])).toBe(`Nothing taken yet. ${why}`);
    const several = workingEmptyWords([on("Alpha"), on("Beta", why), on("Gamma")]);
    expect(several).toBe(`Nothing taken yet. ${why}`);
    expect(several).not.toContain("Earns is on for");
  });

  it("ignores a needsMoney explanation on a disabled agent", () => {
    const disabled = { name: "Hidden", earn: { enabled: false, needsMoney: { text: "Hidden needs money." } } } as unknown as Agent;
    expect(workingEmptyWords([disabled])).toBe(NONE);
    expect(workingEmptyWords([disabled, on("Alpha")])).toBe("Nothing taken yet. Earns is on for Alpha: a job it takes shows up here.");
  });

  it("ignores an empty needsMoney explanation", () => {
    expect(workingEmptyWords([on("Alpha", "")])).toBe("Nothing taken yet. Earns is on for Alpha: a job it takes shows up here.");
  });
});
