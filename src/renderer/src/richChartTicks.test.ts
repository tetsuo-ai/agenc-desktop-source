// Which axis labels stay when a chart gets narrow. Overlapping labels cannot be read, and the last one must survive.
import { describe, expect, it } from "vitest";
import { thinChartTicks } from "./richChart.js";

const measure = (label: string) => label.length * 10;
/** Every label is four characters: 40 wide, so 20 on each side of its position. */
const ticks = (...positions: number[]) => positions.map((position, i) => ({ position, label: `Q${i + 1}26` }));
const positions = (input: ReturnType<typeof ticks>, width: number) => thinChartTicks(input, width, measure).map(t => t.position);

describe("thinning chart ticks", () => {
  it("keeps labels that have room, in order and with their other fields", () => {
    const input = ticks(40, 120, 200).map((tick, id) => ({ ...tick, id }));
    expect(thinChartTicks(input, 240, measure)).toEqual(input);
  });

  it("needs six pixels between two labels", () => {
    expect(positions(ticks(40, 86, 200), 240)).toEqual([40, 86, 200]);
    expect(positions(ticks(40, 85, 200), 240)).toEqual([40, 200]);
  });

  it("measures from the last label shown, not from one it dropped", () => {
    expect(positions(ticks(40, 70, 100, 200), 240)).toEqual([40, 100, 200]);
  });

  it("drops earlier labels, not the last one, when the end is crowded", () => {
    expect(positions(ticks(40, 120, 150), 240)).toEqual([40, 150]);
    expect(positions(ticks(40, 50), 240)).toEqual([50]);
    const wide = [...ticks(40, 90), { position: 100, label: "December" }];
    expect(thinChartTicks(wide, 240, measure)).toEqual([{ position: 100, label: "December" }]);
  });

  it("moves edge labels two pixels inside the panel", () => {
    expect(positions(ticks(0, 100, 200), 200)).toEqual([22, 100, 178]);
    expect(positions(ticks(-50, 400), 200)).toEqual([22, 178]);
  });

  it("starts a label two pixels in when the panel is narrower than the label", () => {
    expect(positions(ticks(5), 30)).toEqual([22]);
    expect(thinChartTicks(ticks(0, 15, 30), 30, measure)).toEqual([{ position: 22, label: "Q326" }]);
  });

  it("returns nothing for no ticks", () => {
    expect(thinChartTicks([], 240, measure)).toEqual([]);
  });

  it("leaves the ticks it was given unchanged", () => {
    const input = ticks(0, 10, 200), before = structuredClone(input);
    expect(positions(input, 200)).toEqual([22, 178]);
    expect(input).toEqual(before);
  });
});
