import { describe, expect, it } from "vitest";
import { z } from "zod";
import { marketToolShapes } from "./marketTools.js";
import { MARKET_TOOLS } from "../../vendor/agenc-wallet/tools.js";
import { checkOutputAgreement } from "../../vendor/agenc-wallet/job-exchange.js";

// Desktop's own MCP shapes must carry the wallet's agreed-outputs fields, or chat
// drops them before the wallet can bind required files to the quote.
describe("chat purchase and review shapes match the wallet", () => {
  it("accepts required files and text-only permission on post and hire", () => {
    for (const tool of ["market_post", "market_hire"] as const) {
      const shape = z.object(marketToolShapes[tool]).passthrough();
      const parsed = shape.parse({ request: "A report.", reward_usd: 1, service: "S".repeat(32), required_files: ["report.csv"], text_only_allowed: false });
      expect(parsed).toMatchObject({ required_files: ["report.csv"], text_only_allowed: false });
      expect(() => shape.parse({ request: "x", reward_usd: 1, service: "S".repeat(32), required_files: ["../x"] })).toThrow();
      const wallet = MARKET_TOOLS.find(t => t.name === tool)!.inputSchema as { properties: Record<string, unknown> };
      expect(Object.keys(wallet.properties)).toEqual(expect.arrayContaining(["required_files", "text_only_allowed"]));
    }
  });

  it("refuses a required file no delivery can carry, with the wallet's own rule and words, before any wallet call", () => {
    for (const tool of ["market_post", "market_hire"] as const) {
      const shape = z.object(marketToolShapes[tool]).passthrough();
      const base = { request: "A report.", reward_usd: 1, service: "S".repeat(32) };
      for (const name of ["report.xlsx", "Makefile", "tool.exe", "photo.jpg", "Chart.PNG"]) {
        const result = shape.safeParse({ ...base, required_files: ["ok.csv", name] });
        expect(result.success, name).toBe(false);
        const message = result.success ? "" : result.error.issues.map(issue => issue.message).join(" ");
        expect(message, name).toContain(`"${name}" cannot be a required file`);
        expect(message, name).toContain("A delivery carries these kinds of file: .png, .webp, .pdf, .zip, .txt, .md, .csv, .json.");
        expect(() => checkOutputAgreement({ requiredFiles: [name], allowTextOnly: false })).toThrow();
      }
      for (const name of ["report.csv", "chart.png", "cover.webp", "paper.pdf", "all.zip", "notes.txt", "README.md", "data.json"])
        expect(shape.safeParse({ ...base, required_files: [name] }).success, name).toBe(true);
    }
  });

  it("accepts the wallet's UUID rating quote IDs", () => {
    const shape = z.object(marketToolShapes.market_review);
    expect(shape.parse({ job_id: "job_1", action: "rate", rating: 5, rating_quote_id: "123e4567-e89b-42d3-a456-426614174000" }).rating_quote_id).toBeDefined();
    expect(() => shape.parse({ job_id: "job_1", action: "rate", rating_quote_id: "not-a-quote" })).toThrow();
  });
});
