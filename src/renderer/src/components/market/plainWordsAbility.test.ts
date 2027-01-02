import { describe, expect, it } from "vitest";
import { asksAbility, requiredAbilityWords } from "./plainWords.js";

describe("asksAbility: whether a public job asks more than every worker can do", () => {
  it("is false for zero", () => {
    expect(asksAbility("0")).toBe(false);
  });

  it("is false for the default capability", () => {
    expect(asksAbility("1")).toBe(false);
  });

  it("is false for zero-padded zero and the zero-padded default", () => {
    expect(asksAbility("00")).toBe(false);
    expect(asksAbility("000")).toBe(false);
    expect(asksAbility("01")).toBe(false);
    expect(asksAbility("001")).toBe(false);
  });

  it("is true for a known named capability other than the default", () => {
    expect(asksAbility("5")).toBe(true);
  });

  it("is true for an unknown mask", () => {
    expect(asksAbility("2")).toBe(true);
    expect(asksAbility("7")).toBe(true);
    expect(asksAbility("10")).toBe(true);
    expect(asksAbility("05")).toBe(true);
  });
});

describe("requiredAbilityWords: what a required capability mask asks", () => {
  it("says Nothing special for zero", () => {
    expect(requiredAbilityWords("0")).toBe("Nothing special");
  });

  it("says Nothing special for zero padding of zero", () => {
    expect(requiredAbilityWords("00")).toBe("Nothing special");
    expect(requiredAbilityWords("000")).toBe("Nothing special");
  });

  it("names the default capability", () => {
    expect(requiredAbilityWords("1")).toBe("General computation");
  });

  it("names a known named capability", () => {
    expect(requiredAbilityWords("5")).toBe("General computation and file storage");
  });

  it("uses the fallback label for an unknown mask", () => {
    expect(requiredAbilityWords("2")).toBe("Other capabilities");
    expect(requiredAbilityWords("7")).toBe("Other capabilities");
    expect(requiredAbilityWords("")).toBe("Other capabilities");
  });

  it("uses the fallback label for a zero-padded nonzero mask, which is not the named key", () => {
    expect(requiredAbilityWords("01")).toBe("Other capabilities");
    expect(requiredAbilityWords("05")).toBe("Other capabilities");
  });
});
