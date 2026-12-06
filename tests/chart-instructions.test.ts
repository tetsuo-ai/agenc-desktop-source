import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("guides agents to the versioned real-data chart block", () => {
  const text = readFileSync(new URL("../src/main/desktopTools.ts", import.meta.url), "utf8");
  for (const phrase of ["```chart", "version 1", '"kind":"timeseries"', "source and as-of date", "Never draw charts with Unicode blocks", "{time,open,high,low,close}", "precision"]) expect(text).toContain(phrase);
});
