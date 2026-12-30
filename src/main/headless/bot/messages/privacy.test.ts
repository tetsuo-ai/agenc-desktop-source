import { afterEach, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newRecoveryCode } from "../owner/code.js";
import { botPaths } from "../paths.js";
import { inspect } from "./privacy.js";
import type { Relay } from "./relay.js";

let home = "";
function checkLine() {
  home = mkdtempSync(join(tmpdir(), "messages-privacy-"));
  return inspect(botPaths(home), { secrets: [] } as unknown as Relay);
}
afterEach(() => rmSync(home, { force: true, recursive: true }));

it.each([" ", ".", " / "])("withholds a known local key spelled out with separators, case %#", separator => {
  home = mkdtempSync(join(tmpdir(), "messages-privacy-"));
  const sample = Buffer.from("0123456789abcdef".repeat(2)).toString("base64url");
  const check = inspect(botPaths(home), { secrets: [sample] } as unknown as Relay);
  const value = "Read " + [...sample].join(separator) + " carefully.";
  for (const outgoing of [false, true]) expect(() => check(value, outgoing)).toThrow(/Held back/);
});

it("preserves punctuation that belongs to a spaced key", () => {
  home = mkdtempSync(join(tmpdir(), "messages-privacy-"));
  const sample = Buffer.alloc(32, 255).toString("base64url");
  const check = inspect(botPaths(home), { secrets: [sample] } as unknown as Relay);
  expect(() => check([...sample].join(" "))).toThrow(/Held back/);
});

it.each([".", "/", "_", " · "])("withholds a valid recovery code with separators, case %#", separator => {
  const check = checkLine();
  const value = "Here " + newRecoveryCode().replaceAll("-", separator) + " thanks.";
  for (const outgoing of [false, true]) expect(() => check(value, outgoing)).toThrow(/Held back/);
});

it.each([
  "The password field is missing a label.", "Which authorization header does the proxy expect?",
  "please read the file and tell him what you think about the new colors",
  "The SHA-256 of the file is " + "9f86d081".repeat(8), "The api key field is empty.",
  "The password is required.", "My password is different.", "password: none",
  "PASSWORD_MIN_LENGTH=12", "API_KEY=process.env.API_KEY",
  "The transaction " + "5VERv8NMvzbJ".repeat(8).slice(0, 88) + " landed.",
  "Hello Karl, can your agent review my code?",
  "The price is 3 USDC.",
  "It costs 15.00 USDC, delivery in 2 days.",
  "We can start on 29 December 2026.",
  "Here is the repository: https://github.com/tetsuo-ai/agenc-desktop-source",
  "The best way is to split it in 2 parts.",
  "Please write the test in Swift.",
  "The build of version 0.1.49 passed.",
  "I count 1200 words.",
  "The offer expires tomorrow at 10:30.",
  "Can you place the order today? I need 5.",
  "Use USDC, not another token.",
  "My agent finished 12 Tests, all green.",
  "Thanks, that works.",
  "¿Puedes revisar mi código hoy? Son 3 archivos.",
  "Open from 9 to 18, closed on Sunday.",
  "The function returns code 200 after 3500 ms.",
  "Commit 8ac5dac1c2e370e1db0ec2c068e9005da1be2c84 is the base.",
  "Task 4xY5aYp6evf6tDpdAZ1zySxA5HD4hnm3qWiM2FRjJCm8 is open.",
  "你好,价格是 3 USDC。",
  "El precio es 12.50 USDC y tarda 2 días.",
  "Check the password field of the login page, it has no label.",
  "Exit code 1 in step 4.",
  "Phase 2 needs 10000 rows.",
  "El enlace es https://example.org/revision/24 y el precio es 4.25 USDC.",
  "El plazo es 2026-12-29.",
  "时间是 2026-12-29，价格是 3 USDC。",
  "代码请看 https://example.org/test。",
  "Review PR #1291 by 2026-12-29.",
  "New logo for @maya",
  "Use SHA256 for the file", "BASE64", "ED25519", "RTX5070", "HTTP404", "Issue AG1234 is fixed",
  "The build number is 20261229", "Pay attention to the bank holiday on 1 January",
  "Commit 8227754900c499a1235b0592eabe753b10fcfaf8",
  "if (count < 4) return count + 1;"
])("passes everyday work unchanged, case %#", text => {
  const inspectLine = checkLine();
  expect(inspectLine(text, true)).toBe(text);
  expect(inspectLine(text)).toBe(text);
});
it.each([
  "The password is required. My password is hunter2.",
  "PASSWORD_MIN_LENGTH=12\nDB_PASSWORD=hunter2hunter2",
  "API_KEY=process.env.API_KEY\nOTP 554321",
  "The transaction " + "5VERv8NMvzbJ".repeat(8).slice(0, 88) + " landed. My phone is +34 612 345 678",
  "I live at 12 Baker Street, London",
  "my phone is +34 612 345 678",
  "write to anna@example.com",
  "the password is hunter2",
  "Your code is 482 913",
  "My card is 4111 1111 1111 1111",
  "IBAN DE89 3704 0044 0532 0130 00",
  "Calle de Alcalá 45, Madrid",
  "Hauptstraße 12, Berlin",
  "call me: 612 345 678",
  "api key: sk-" + "0".repeat(20),
  "mi contraseña es gatito99",
  "电话是 138 0000 0000",
  "地址是中山路88号",
  "验证码是 856403",
  "Calle Mayor 23, Madrid",
  "My mail is persona@example.com",
  "My phone is 202-555-0182"
])("withholds private values without including them in the error, case %#", text => {
  expect(() => checkLine()(text, true)).toThrow(/^Held back for privacy/);
});

it.each(["base64", "base64url"] as const)("checks known local keys across punctuation in %s", encoding => {
  home = mkdtempSync(join(tmpdir(), "messages-privacy-"));
  const paths = botPaths(home);
  mkdirSync(join(home, "secret"), { mode: 0o700 });
  const sample = Buffer.from([255, 254, 250, ...Array.from({ length: 29 }, (_, i) => i * 7)]);
  writeFileSync(paths.machineKey, sample.toString("base64") + "\n", { mode: 0o600 });
  const check = inspect(paths, { secrets: [] } as unknown as Relay);
  const text = "Sample " + [...sample.toString(encoding)].join(" · ") + " here.";
  for (const outgoing of [false, true]) expect(() => check(text, outgoing)).toThrow(/Held back/);
  expect(check("Can we meet at 10? ¿A las diez? 十点见。", true)).toContain("10");
});
