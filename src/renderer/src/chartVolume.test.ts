// Short volume labels. The suffix follows the size without its sign; the separators follow the locale.
import { describe, expect, it } from "vitest";
import { compactVolume } from "./chartPresentation.js";

describe("chart volume labels", () => {
  it.each([
    [0, "0", "0"],
    [999, "999", "999"],
    [1_000, "1K", "1K"],
    [1_250, "1.25K", "1,25K"],
    [999_990, "999.99K", "999,99K"],
    [1_000_000, "1M", "1M"],
    [2_345_678, "2.35M", "2,35M"],
    [999_990_000, "999.99M", "999,99M"],
    [1_000_000_000, "1B", "1B"],
    [7_654_000_000, "7.65B", "7,65B"],
    [1_234_500_000_000, "1,234.5B", "1.234,5B"],
  ])("writes %d in English and German", (value, english, german) => {
    expect(compactVolume(value, "en-US")).toBe(english);
    expect(compactVolume(value, "de-DE")).toBe(german);
  });

  it("shows no decimals below a thousand, and at most two above", () => {
    expect(compactVolume(12.4, "en-US")).toBe("12");
    expect(compactVolume(12.4, "de-DE")).toBe("12");
    expect(compactVolume(1_234.5678, "en-US")).toBe("1.23K");
    expect(compactVolume(1_234.5678, "de-DE")).toBe("1,23K");
  });

  it("picks the same suffix for a negative fractional value", () => {
    expect(compactVolume(-1_234.5, "en-US")).toBe("-1.23K");
    expect(compactVolume(-1_234.5, "de-DE")).toBe("-1,23K");
    expect(compactVolume(-2_500_000.75, "en-US")).toBe("-2.5M");
    expect(compactVolume(-2_500_000.75, "de-DE")).toBe("-2,5M");
    expect(compactVolume(-12.4, "en-US")).toBe("-12");
  });
});
