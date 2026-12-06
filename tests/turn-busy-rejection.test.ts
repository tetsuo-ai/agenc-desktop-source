import { describe, expect, it } from "vitest";

import { isTurnBusyRejection } from "../src/main/daemon.js";

describe("a refused effort change while a turn runs", () => {
  it("reads as the daemon saying busy", () => {
    expect(isTurnBusyRejection(new Error("Reasoning effort can only change between turns"))).toBe(true);
    expect(isTurnBusyRejection("Reasoning effort can only change between turns")).toBe(true);
  });

  it("leaves other effort failures as failures", () => {
    expect(isTurnBusyRejection(new Error("The selected model does not support this reasoning effort"))).toBe(false);
    expect(isTurnBusyRejection(new Error("Core could not apply the selected reasoning effort"))).toBe(false);
    expect(isTurnBusyRejection(undefined)).toBe(false);
  });
});
