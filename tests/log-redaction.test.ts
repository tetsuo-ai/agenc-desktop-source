import { describe, expect, it } from "vitest";
import { redactForLog } from "../src/main/logRedaction.js";

describe("redactForLog", () => {
  it("keeps stack frames readable", () => {
    const error = new Error("relay closed the socket");
    error.stack = "Error: relay closed the socket\n    at ConnectionsBridge.request (/Applications/AgenC.app/Contents/Resources/app.asar/out/main/index.js:4211:17)\n    at async pair (node:internal/process/task_queues:95:5)";
    const text = redactForLog(error);
    expect(text).toContain("relay closed the socket");
    expect(text).toContain("/Applications/AgenC.app/Contents/Resources/app.asar/out/main/index.js:4211:17");
    expect(text).toContain("node:internal/process/task_queues:95:5");
  });
  it("drops URL query strings, fragments and user info but keeps the host and path", () => {
    expect(redactForLog("GET https://relay.example/v1/pair?ticket=abc&x=1#part failed")).toBe("GET https://relay.example/v1/pair?[redacted] failed");
    expect(redactForLog("wss://me:hunter2@relay.example/socket")).toBe("wss://[redacted]@relay.example/socket");
  });
  it("redacts bearer tokens, JWTs and long opaque strings", () => {
    expect(redactForLog("Authorization: Bearer abcdefghijklmnop")).not.toContain("abcdefghijklmnop");
    expect(redactForLog("Authorization: bearer abc")).toBe("Authorization: bearer [redacted]");
    expect(redactForLog("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_value_here")).toBe("jwt [redacted]");
    expect(redactForLog("session 0123456789abcdef0123456789abcdef01 lost")).toBe("session [redacted] lost");
  });
  it("bounds the logged length", () => {
    expect(redactForLog("x ".repeat(10_000)).length).toBeLessThanOrEqual(4096);
  });
});
