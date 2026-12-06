import { expect, it } from "vitest";
import { compactRunOutput, runOutputLabel, runOutputText, runWaitingForInput, unsafeRunText } from "./runCommand.js";

it("keeps only visible safe command text and bounds inline output", () => {
  expect(unsafeRunText("echo first\necho second\targ")).toBe(false);
  expect(unsafeRunText("echo \u2066hidden\u2069")).toBe(true);
  expect(unsafeRunText("echo \u001b[31m")).toBe(true);
  for (const hidden of ["\u200e", "\u200f", "\u061c", "\u200b", "\u202e", "\u2066", "\u00ad"])
    expect(unsafeRunText(`echo ok${hidden}hidden`)).toBe(true);
  expect(compactRunOutput("\u001b[31mred\u001b[0m")).toBe("red");
  const lines = Array.from({ length: 250 }, (_, i) => `line-${i}`).join("\n");
  expect(compactRunOutput(lines).split("\n")).toHaveLength(200);
  expect(compactRunOutput("x".repeat(20_000))).toHaveLength(16_384);
  expect(runOutputLabel(true)).toBe("Running");
  expect(runOutputLabel(false, 1)).toBe("Exit code 1");
  expect(runOutputText("", false)).toBe("(no output)");
  expect(runOutputText("live", true)).toBe("live");
});

it("shows the input hint after silence or an unanswered prompt", () => {
  expect(runWaitingForInput("", true, 1000, 2999)).toBe(false);
  expect(runWaitingForInput("", true, 1000, 3000)).toBe(true);
  expect(runWaitingForInput("Paste your key: ", true, 1000, 1100)).toBe(true);
  expect(runWaitingForInput("Ready? ", true, 1000, 1100)).toBe(true);
  expect(runWaitingForInput("Starting server\n", true, 1000, 4000)).toBe(false);
  expect(runWaitingForInput("Paste your key: ", false, 1000, 4000)).toBe(false);
});
