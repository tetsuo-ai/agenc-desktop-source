// The axis label for scale times factor. It is made from logarithms because the product itself may not fit in a number.
import { describe, expect, it } from "vitest";
import { scientificLabel } from "./richChart.js";

describe("scientific chart labels", () => {
  it.each([
    [1, 2.5e-7, "2.5e-7"],
    [1e-300, 3e-20, "3e-320"],
    [1e-200, 4e-200, "4e-400"],
    [5e-324, 1, "4.941e-324"],
  ])("labels the tiny value %d x %d", (scale, factor, label) => {
    expect(scientificLabel(scale, factor)).toBe(label);
  });

  it.each([
    [1, 1.5e21, "1.5e21"],
    [2e150, 3e150, "6e300"],
    [1e200, 2e200, "2e400"],
    [Number.MAX_VALUE, 1, "1.798e308"],
  ])("labels the large value %d x %d", (scale, factor, label) => {
    expect(scientificLabel(scale, factor)).toBe(label);
  });

  it("writes every exact power of ten with a mantissa of one", () => {
    for (let n = -307; n <= 308; n++) expect(scientificLabel(Number(`1e${n}`), 1)).toBe(`1e${n}`);
    expect(scientificLabel(1e-5, 1e5)).toBe("1e0");
    expect(scientificLabel(0.001, 0.001)).toBe("1e-6");
  });

  it("keeps four significant digits", () => {
    expect(scientificLabel(1, 123_449)).toBe("1.234e5");
    expect(scientificLabel(1, 123_460)).toBe("1.235e5");
    expect(scientificLabel(1, 1.0004e8)).toBe("1e8");
  });

  it("moves to the next exponent when the mantissa rounds up to ten", () => {
    expect(scientificLabel(1, 99_994)).toBe("9.999e4");
    expect(scientificLabel(1, 99_996)).toBe("1e5");
    expect(scientificLabel(1, 9.9996e-8)).toBe("1e-7");
    expect(scientificLabel(1, 0.99996)).toBe("1e0");
    expect(scientificLabel(9.9998e200, 1e200)).toBe("1e401");
  });
});
