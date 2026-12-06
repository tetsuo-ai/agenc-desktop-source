import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { plainUserAgent } from "../src/main/plainUserAgent.js";

const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the browser identity sites see", () => {
  it("is a plain Chrome string that keeps the Chrome major version", () => {
    expect(plainUserAgent("130.0.6723.191", "linux")).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    );
    expect(plainUserAgent("130.0.6723.191", "darwin")).toContain("(Macintosh; Intel Mac OS X 10_15_7)");
    expect(plainUserAgent("130.0.6723.191", "win32")).toContain("(Windows NT 10.0; Win64; x64)");
  });

  it("never names AgenC, its version or Electron", () => {
    const ua = plainUserAgent();
    expect(ua).not.toMatch(/agenc|electron/i);
    expect(ua).not.toContain("0.1.");
    expect(ua).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
  });

  it("is the app's fallback before the first window, and the link preview fetcher and the in-app browser use it", () => {
    const index = source("src/main/index.ts");
    const set = index.indexOf("app.userAgentFallback = plainUserAgent()");
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(index.indexOf("new BrowserWindow("));
    expect(set).toBeLessThan(index.indexOf("app.whenReady()"));
    const preview = source("src/main/linkPreview.ts");
    expect(preview).toContain('"User-Agent": plainUserAgent()');
    expect(preview).not.toContain("userAgentFallback");
    const pane = source("src/main/browserPane.ts");
    expect(pane).toContain("partition.setUserAgent(plainUserAgent())");
    expect(pane).not.toContain('setUserAgent(preset === "responsive" ? ""');
  });
});
