import { expect, it } from "vitest";
import { agentText, personalData } from "./agentTools.js";

// An agent talks about passwords, keys and wallets all day. Only a value is held back.
it.each([
  "The password field is missing a label.", "The password is required.", "Which authorization header does the proxy expect?",
  "The error says: authorization: header is missing", "Store the credentials in the keychain, not in a file.",
  "The api key field is empty on Linux, it works on macOS.", "Does the secret stay in the keychain?",
  "Use credentials: 'include' in the fetch call.", "The pin in the header is 14px wide.", "The exit code is 1.",
  "The error code is 0x80070005.", "The access token expires after 3600 seconds.", "La clave del objeto es name.",
  "please read the file and tell him what you think about the new colors",
  "Pay goes to " + "AJy5U9MzUTFv".repeat(4).slice(0, 44) + ", 3.00 USDC.",
  "The SHA-256 of the file is " + "9f86d081".repeat(8), "The transaction " + "5VERv8NMvzbJ".repeat(8).slice(0, 88) + " landed.",
  "Which commit? " + "82277549cb".repeat(4), "这个函数返回一个 token 列表",
])("lets ordinary work talk through: %s", text => {
  expect(agentText(text, true)).toBe(true);
  expect(personalData(text)).toBe(false);
});

it.each([
  "password: swordfish", "Password = Tr0ub4dor", "the password is hunter2", "My API key is abc", "the passphrase is 'correcthorse'",
  "my api key is 8f3k2j4h5g6d7s8a", "Authorization: Bearer 8f3k2j4h5g6d7s8a9q", "the code is 482 913", "OTP 554321",
  "la contraseña es gato123", "密码是 abc12345", "sk-" + "a1".repeat(12), "The private key is " + "9f86d081".repeat(8),
  "private key " + "5Kb8kLf9zgWQ".repeat(5).slice(0, 51), "here it is: " + "5VERv8NMvzbJ".repeat(8).slice(0, 88),
  "[" + Array(64).fill("12").join(",") + "]",
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
  "1. legal 2. winner 3. thank 4. year 5. wave 6. sausage 7. worth 8. useful 9. legal 10. winner 11. thank 12. yellow",
])("holds a secret back: %s", text => { expect(agentText(text, true)).toBe(false); });

it("holds back service keys even across a line break", () => {
  for (const key of ["sk_test_" + "aB3".repeat(8), "rk_live_abcdefghijklmnop1234",
    "glpat-abcdefghijklmnopqrst", "npm_abcdefghijklmnopqrstuvwxyz0123456789", "sk-" + "ab".repeat(12), "eyJ" + "a".repeat(15) + ".bbbbbbbb.cccccccc"]) {
    expect.soft(agentText(key, true), key).toBe(false);
    expect.soft(agentText(key.slice(0, 12) + "\n" + key.slice(12), true), key).toBe(false);
  }
});

it("holds back 64 hex digits unless the message names a public digest", () => {
  const hex = "9F86d081".repeat(8);
  for (const token of [hex, "0x" + hex, "0X" + hex, "a".repeat(64)]) {
    for (const text of [token, "Here it is: " + token, "Signature " + token, "rehash " + token, "private key hash " + token])
      expect.soft(agentText(text, true), text).toBe(false);
    for (const label of ["hash", "Checksum", "digest", "SHA-256", "fingerprint", "commit"])
      expect.soft(agentText(label + ": " + token, true), label).toBe(true);
  }
  expect(agentText(hex.slice(0, 32) + "\n" + hex.slice(32), true)).toBe(false);
});

it("holds back private settings and labelled values", () => {
  for (const line of [
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY", 'ENCRYPTION_KEY="abcdefghijklmnopqrstuvwxyz123456"',
    "DB_PASSWORD=hunter2hunter2", "passphrase: correct horse battery staple", "Passwort: geheim123",
    "mot de passe : secret123", "senha: segredo123", "пароль: секрет123", "パスワード: himitsu123",
    "비밀번호: himitsu123", "parola d'ordine: segreto123", "wachtwoord: geheim123",
  ]) expect.soft(agentText(line, true), line).toBe(false);
});

it("recognizes recovery words across different separators and cases", () => {
  const words = "legal winner thank year wave sausage worth useful legal winner thank yellow".split(" ");
  for (const line of [words.join(" ").toUpperCase(), words.map(w => '"' + w + '"').join(", "),
    words.map((w, i) => (i + 1) + ") " + w.toUpperCase()).join("\n"), words.join("-"), words.concat(words).join("\n"),
    "Here are my words: " + words.join(" ") + "."])
    expect.soft(agentText(line, true), line).toBe(false);
});

it("lets ordinary states, code and lists through", () => {
  for (const line of [
    "The secret is out.", "The seed is planted.", "My password is different.", "The API key is rotated.",
    "The authorization is pending.", "The secret was revealed.", "password: none",
    "milk eggs bread butter cheese apples bananas oranges grapes pears plums peaches lemons",
    "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima",
    "MAX_TOKENS=4096", "API_KEY=process.env.API_KEY", "PASSWORD_MIN_LENGTH=12",
    "The code costs 3.00 USDC for 1000 tokens. Check the signature.",
  ]) expect.soft(agentText(line, true), line).toBe(true);
});

it("distinguishes numbers and dates from personal details", () => {
  for (const line of ["Order 1234567890123 shipped.", "Timestamp 20261229123456", "Call 2026-12-29 to confirm.", "Ticket 1234-5678-9012-3456"])
    expect.soft(personalData(line), line).toBe(false);
  for (const line of ["(555) 123-4567", "4242 4242 4242 4242", "Call 555-1234", "+44 20 7946 0123", "+1 555 123 4567",
    "test@example.org", "123 Green Street", "32 North Oak Grove Lane", "Calle de la Luna 5", "Hauptstraße 3", "DE89 3704 0044 0532 0130 00"])
    expect.soft(personalData(line), line).toBe(true);
});

it("blocks exported Solana keys under a transaction label and lets bare signatures and public addresses through", async () => {
  const { base58, testKey } = await import("../headless/bot/testing/keys.js");
  const { createPrivateKey, sign } = await import("node:crypto");
  const { key, own, seed } = testKey(Buffer.alloc(32, 0));
  const signature = sign(null, Buffer.from("test"), createPrivateKey({
    format: "der", type: "pkcs8", key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  }));
  for (const bytes of [key, testKey(Buffer.alloc(32, 12)).key]) {
    for (const text of [base58(bytes), JSON.stringify([...bytes]), bytes.toString("hex"), "0x" + bytes.toString("hex")]) {
      expect.soft(agentText("Signature " + text)).toBe(false);
      expect.soft(agentText(text)).toBe(false);
    }
  }
  for (const text of [base58(own), base58(signature), signature.toString("hex")])
    expect.soft(agentText(text)).toBe(true);
});

it("holds back AgenC backup files, codes and recovery words in a JSON list", async () => {
  const { newRecoveryCode } = await import("../headless/bot/owner/code.js");
  const code = newRecoveryCode();
  for (const text of ['{"format":"agenc-wallet-backup","sealed":"abc"}', "AgenC Market backup 2026-12-29.agencbackup",
    code, code.toLowerCase().replaceAll("-"," "), code.replaceAll("-",""),
    JSON.stringify([...Array(11).fill("abandon"),"about"]), "abandon ".repeat(11) + "about!"]) {
    expect.soft(agentText(text, true)).toBe(false);
  }
});
