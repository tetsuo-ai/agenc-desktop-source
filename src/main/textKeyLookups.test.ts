import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, nativeImage: {} }));
import { decodeEntities } from "./linkPreview.js";
import { displayArtifactFileName } from "./displayArtifactFile.js";
import { goalChildStep } from "./goalApprovals.js";

it("does not resolve prototype names as HTML entities, file MIME types, or workflow stages", () => {
  for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype"]) {
    expect(decodeEntities(`&${name};`)).toBe(`&${name};`);
    expect(displayArtifactFileName("report", name)).toBeNull();
    expect(goalChildStep("run", undefined, name)).toBeUndefined();
    expect(goalChildStep("run", `/root/run_${name}_1`, undefined)).toBeUndefined();
  }
  expect(decodeEntities("&amp; &lt;")).toBe("& <");
  expect(displayArtifactFileName("report", "text/plain")).toBe("report.txt");
  expect(goalChildStep("run", undefined, "workflow.plan")).toBe("plan");
});
