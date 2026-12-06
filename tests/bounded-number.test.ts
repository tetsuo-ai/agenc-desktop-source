import { describe, expect, it } from "vitest";

import { boundedNumberInRange, resolveBoundedNumber } from "../src/renderer/src/boundedNumber.js";

const spend = { min: 0, max: 1000 };
const hours = { min: 0, max: 24 };
const uiSize = { min: 12, max: 18, integer: true };

describe("a bounded number while it is being typed", () => {
  it("applies a value that already sits inside the bounds", () => {
    expect(boundedNumberInRange("16", uiSize)).toBe(16);
    expect(boundedNumberInRange("50", spend)).toBe(50);
    expect(boundedNumberInRange("2.5", hours)).toBe(2.5);
    expect(boundedNumberInRange("0", spend)).toBe(0);
  });

  it("waits on a half typed, empty or out-of-range draft", () => {
    // "1" on the way to "16" used to be rejected and the field snapped back.
    expect(boundedNumberInRange("1", uiSize)).toBeNull();
    expect(boundedNumberInRange("", spend)).toBeNull();
    expect(boundedNumberInRange("-", spend)).toBeNull();
    expect(boundedNumberInRange("5000", spend)).toBeNull();
    expect(boundedNumberInRange("12.5", uiSize)).toBeNull();
  });
});

describe("a bounded number once typing is finished", () => {
  it("keeps the current value for empty or non-numeric text instead of storing 0", () => {
    expect(resolveBoundedNumber("", 20, spend)).toEqual({ value: 20, message: "Enter a number from 0 to 1000." });
    expect(resolveBoundedNumber("-", 3, hours)).toEqual({ value: 3, message: "Enter a number from 0 to 24." });
    expect(resolveBoundedNumber("later", 13, uiSize)).toEqual({ value: 13, message: "Enter a number from 12 to 18." });
  });

  it("clamps out-of-range values and says so", () => {
    expect(resolveBoundedNumber("5000", 20, spend)).toEqual({ value: 1000, message: "The highest value is 1000." });
    expect(resolveBoundedNumber("99", 3, hours)).toEqual({ value: 24, message: "The highest value is 24." });
    expect(resolveBoundedNumber("-3", 20, spend)).toEqual({ value: 0, message: "The lowest value is 0." });
    expect(resolveBoundedNumber("1", 13, uiSize)).toEqual({ value: 12, message: "The lowest value is 12." });
  });

  it("takes an in-range value as typed, rounding where only whole numbers apply", () => {
    expect(resolveBoundedNumber("16", 13, uiSize)).toEqual({ value: 16, message: null });
    expect(resolveBoundedNumber(" 2.5 ", 3, hours)).toEqual({ value: 2.5, message: null });
    expect(resolveBoundedNumber("0", 20, spend)).toEqual({ value: 0, message: null });
    expect(resolveBoundedNumber("15.6", 13, uiSize)).toEqual({ value: 16, message: null });
  });
});
