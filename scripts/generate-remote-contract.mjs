#!/usr/bin/env node
/** Mirror only the public Core Telegram types. The remote pairing contract went with the AgenC sign-in (Core #3639). */
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv[2]) throw new Error("Usage: node scripts/generate-remote-contract.mjs <core-checkout>");
const telegram = readFileSync(join(resolve(process.argv[2]), "runtime/src/gateway/owner-telegram-types.ts"), "utf8");
const telegramBoundary = telegram.indexOf("export interface OwnerTelegramBinding");
if (telegramBoundary < 0) throw new Error("Telegram contract boundary changed; inspect before mirroring.");
writeFileSync(join(root, "src/vendor/agenc-sdk/telegram.generated.ts"),
  `/** Generated public Core Telegram types. Do not edit.\n * Source snapshot SHA-256: ${createHash("sha256").update(telegram).digest("hex")}\n */\n${telegram.slice(0, telegramBoundary)}`);
