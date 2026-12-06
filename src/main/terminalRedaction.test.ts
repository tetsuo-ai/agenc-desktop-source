import { expect, it } from "vitest";
import { redactTerminalResult, redactTerminalText, TerminalRedactionBoundary } from "./terminalRedaction.js";

it("redacts terminal credentials before tool results reach the model", () => {
  const samples = [
    "sk-1234567890abcdefghijkl", "sk-ant-1234567890abcdefghijkl", "xai-1234567890abcdefghijkl",
    "ghp_1234567890abcdefghijkl", "gho_1234567890abcdefghijkl", "github_pat_1234567890abcdefghijkl",
    "glpat-1234567890abcdefghijkl", "AKIA1234567890ABCDEF", "AIza1234567890abcdefghijkl",
    "xoxb-1234567890-abcdefghijkl", "xoxp-1234567890-abcdefghijkl",
  ];
  for (const secret of samples) expect(redactTerminalText(`value ${secret} end`)).toBe("value [redacted] end");
  expect(redactTerminalText("Bearer abc.def.ghi")).toBe("Bearer [redacted]");
  expect(redactTerminalText("export OPENAI_API_KEY=plainsecret\nenv MY_TOKEN='secret value'\nset PASSWORD=hunter2"))
    .toBe("export OPENAI_API_KEY=[redacted]\nenv MY_TOKEN=[redacted]\nset PASSWORD=[redacted]");
  expect(redactTerminalText("-----BEGIN PRIVATE KEY-----\nsecretdata\n-----END PRIVATE KEY-----"))
    .toBe("[redacted private key]");
  expect(redactTerminalResult({ text: "c.def" }, "Bearer abc.def.ghi").text).toBe("[redacted]");
});

it("normalizes terminal controls and redacts structured secret values", () => {
  expect(redactTerminalText('{"OPENAI_API_KEY":"plainsecret"}')).toBe('{"OPENAI_API_KEY":[redacted]}');
  expect(redactTerminalText("$env:OPENAI_API_KEY='plainsecret'")).toBe("$env:OPENAI_API_KEY=[redacted]");
  expect(redactTerminalText("Set-Item env:MY_TOKEN 'plainsecret'")).toBe("Set-Item env:MY_TOKEN [redacted]");
  expect(redactTerminalText("MY_SECRET=plainsecret")).toBe("MY_SECRET=[redacted]");
  expect(redactTerminalText("DB_PASSWORD=plainsecret")).toBe("DB_PASSWORD=[redacted]");
  expect(redactTerminalText('{"service_token":"plainsecret"}')).toBe('{"service_token":[redacted]}');
  expect(redactTerminalText("OLD=wrong\rPASSWORD=plainsecret\n")).toBe("PASSWORD=[redacted]\n");
  expect(redactTerminalText("\x1b]0;title\x07\x1b[31mPASSWORD=plainsecret\x1b[0m\n")).toBe("PASSWORD=[redacted]\n");
  expect(redactTerminalText("commit 97e625f748b902e59985c02523a6162d95c0085e\n"))
    .toBe("commit 97e625f748b902e59985c02523a6162d95c0085e\n");
  expect(redactTerminalText("id 123e4567-e89b-12d3-a456-426614174000\n"))
    .toBe("id 123e4567-e89b-12d3-a456-426614174000\n");
});

it("masks raw secrets before erase and cursor controls, then masks the displayed line", () => {
  expect(redactTerminalText("PASSWORD=plainsecret\r\x1b[2Kok\n")).toBe("ok\n");
  expect(redactTerminalText("PASSWORD=plainsecret\r\x1b[Kok\n")).toBe("ok\n");
  expect(redactTerminalText("PASSWORD=plainsecret\x1b[1K\rOK\n")).toBe("OK\n");
  expect(redactTerminalText("PASSWORD=plainsecret\x1b[11D\x1b[0Kdone\n")).toBe("PASSWORD=[redacted]\n");
  expect(redactTerminalText("PASSWORD=plainsecret\x1b[99Xok\n")).not.toContain("plainsecret");
  expect(redactTerminalText("PASSWORD=plainsecret\x1b[?25lok\nnext\n")).toBe("next\n");
});

it("redacts common JSON secret field names regardless of case", () => {
  for (const name of ["token", "apiKey", "api_key", "accessToken", "refreshToken", "clientSecret",
    "secret", "password", "passwd", "privateKey", "authorization", "bearer",
    "service_token", "service_key", "service_secret", "service_password", "APIKEY"]) {
    expect(redactTerminalText(`{"${name}":"plainsecret"}`), name).toBe(`{"${name}":[redacted]}`);
  }
});

it("withholds a trailing partial token across cursor reads", () => {
  const first = "OPENAI_API_KEY=pla";
  expect(redactTerminalResult({ text: first, state: "running" }, first).text).not.toContain("pla");
  const full = first + "insecret\n";
  expect(redactTerminalResult({ text: "insecret\n", state: "running" }, full).text).not.toContain("insecret");
  expect(redactTerminalResult({ text: full, state: "exited" }, full).text).toBe("OPENAI_API_KEY=[redacted]\n");
  expect(redactTerminalResult({ text: "sk-123", state: "running" }, "sk-123").text).not.toContain("sk-123");
  expect(redactTerminalResult({ text: "-----BEGIN PRIVATE KEY-----\nplainsecret\n", state: "running" }).text)
    .toBe("[redacted private key]");
});

it("withholds an unfinished quoted credential as one value across reads and after exit", () => {
  const partial = 'PASSWORD="alpha bravo charlie';
  expect(redactTerminalResult({ text: partial, state: "running" }).text).toBe("PASSWORD=[redacted]");
  expect(redactTerminalResult({ text: partial, state: "exited" }).text).toBe("PASSWORD=[redacted]");
  expect(redactTerminalResult({ text: 'bravo charlie', state: "running" }, partial).text).toBe("[redacted]");
  expect(redactTerminalResult({ text: '{"token":"alpha bravo', state: "running" }).text)
    .toBe('{"token":[redacted]');
});

it("bounds cursor expansion and the normalized output of a single read", () => {
  expect(redactTerminalResult({ text: "\x1b[999999Gx\n", state: "exited" }).text.length)
    .toBeLessThanOrEqual(1001);
  const raw = ('\x1b[999999Gx\n').repeat(1000);
  const started = performance.now();
  const result = redactTerminalResult({ text: raw, state: "exited" }).text;
  expect(result.length).toBeLessThanOrEqual(64 * 1024);
  expect(performance.now() - started).toBeLessThan(1000);
});

it("masks recorded input lines, chunks, and partial echoes while retaining other output", () => {
  const input = ["hunter2"];
  expect(redactTerminalResult({ text: "Token: hunter2\nOK\n", state: "exited" }, undefined, false, input).text)
    .toBe("Token: [redacted]\nOK\n");
  expect(redactTerminalResult({ text: "Token: hun", state: "running" }, undefined, false, input).text)
    .not.toContain("hun");
  expect(redactTerminalResult({ text: "ter2\n", state: "running" }, "Token: hunter2\n", false, input).text)
    .toBe("[redacted]\n");
});

it("redacts adversarial long values within 50 ms each", () => {
  const cases = [
    'PASSWORD="' + "\\".repeat(50_000),
    'PASSWORD="' + 'PASSWORD="'.repeat(5_000),
    "-----BEGIN " + " ".repeat(50_000) + "X",
    "x".repeat(50_000) + " ",
  ];
  for (const input of cases) {
    const started = performance.now();
    const output = redactTerminalResult({ text: input, state: "running" }).text;
    expect(performance.now() - started, input.slice(0, 32)).toBeLessThan(50);
    expect(output.length).toBeLessThanOrEqual(64 * 1024);
  }
});

it("tracks quoted and typed context when the buffer cuts through its opening line", () => {
  const boundary = new TerminalRedactionBoundary();
  boundary.feed('PASSWORD="alpha\\');
  const escaped = '" still secret\nmore secret"\nhello\n';
  expect(redactTerminalResult({ text: escaped, state: "running" }, escaped, true, [], boundary.cut).text)
    .toBe("[redacted]\n[redacted]\nhello\n");
  const splitOpener = '"alpha\nmore secret"\nhello\n';
  expect(redactTerminalResult({ text: splitOpener, state: "running" }, splitOpener, true).text)
    .toBe("[redacted]\n[redacted]\nhello\n");
  expect(redactTerminalResult({ text: "ter2\nOK\n", state: "running" }, "ter2\nOK\n", true,
    ["hunter2"]).text).toBe("[redacted]\nOK\n");
  const ordinary = new TerminalRedactionBoundary();
  ordinary.feed("x".repeat(300) + " don't\n");
  expect(ordinary.cut.quote).toBeNull();
  expect(redactTerminalResult({ text: "it's fine\nhello\n", state: "running" }, "it's fine\nhello\n", true).text)
    .toBe("[redacted]\nhello\n");
});
