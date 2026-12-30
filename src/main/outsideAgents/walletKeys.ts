import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { chatWallet } from "../chatWallet.js";
import { walletText } from "../messages/walletText.js";

// A wallet's key can also come in with the environment of a login shell. Its
// name is enough, unless the value is a path: files are the wall's part.
const names = /(?:^|_)(?:PRIVATE_KEY|SECRET_KEY|KEYPAIR|MNEMONIC|SEED_PHRASE)(?:_|$)/i;
const file = (value: string) => /^(?:~|\.{1,2})\//.test(value) || (isAbsolute(value) && existsSync(value));

export function walletKeys(env: Readonly<Record<string, string>>): string[] {
  return Object.keys(env).filter(name => {
    const value = env[name]!.trim();
    return value !== "" && !file(value) &&
      (names.test(name) || walletText(value, true) || /^\[[\d,\s]{63,}\]$/.test(value));
  });
}

/**
 * Takes a wallet's keys out of the environment of a chat that already talks with others. Any other chat keeps its
 * environment. False: this process has such a key, so it must never read another person's words.
 */
export function withoutWalletKeys(env: Record<string, string>, chat: string | undefined): boolean {
  const keys = walletKeys(env);
  if (!chat || chatWallet.state(chat) !== "messages") return keys.length === 0;
  for (const name of keys) delete env[name];
  return true;
}
