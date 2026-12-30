// Whoever opens Market for the first time knows of no wallet: it is their balance, an agent's own money, or Market
// (AGENTS.md, Words). Nor of what runs behind it: no escrow, lamports, signatures, transactions, network names or basis
// points. The preview check sees the screens it walks to. This one reads every text the screens have.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { WALLET_UPDATE_LINE, WALLET_UPDATE_RESTART_LINE } from "../src/main/market/marketHost.js";
import { ROOM_NEEDS_UPDATE } from "../src/main/market/roomCheckWords.js";
import { HANDOVER_WORDS } from "../src/main/market/updateHandover.js";

const root = resolve(import.meta.dirname, "..");
/** On its own, not a part of a name such as `wallet.quoteHire` or `market-wallet-side`. */
const WORD = /(?<![\w-])(?:wallets?|escrows?|lamports?|signatures?|transactions?|mainnet|basis points?)(?![\w-]|\.\w)/i;

/** Every sentence and label in the code of these folders that has one of the words, with its file. */
function named(...folders: string[]): string[] {
  const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    return entry.isDirectory() ? files(path) : /\.tsx?$/.test(path) && !/\.test\./.test(path) ? [path] : [];
  });
  return folders.flatMap((folder) => files(join(root, folder))).flatMap((path) => {
    const code = readFileSync(path, "utf8"), found: string[] = [];
    if (!WORD.test(code)) return found;
    const say = (text: string) => {
      const words = text.replace(/\s+/g, " ").trim();
      if (WORD.test(words) && words.includes(" ")) found.push(`${relative(root, path).replaceAll("\\", "/")}: ${words}`);
    };
    const look = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) say(node.text);
      else if (ts.isTemplateExpression(node)) say(node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join(""));
      ts.forEachChild(node, look);
    };
    look(ts.createSourceFile(path, code, ts.ScriptTarget.Latest));
    return found;
  });
}

it("no screen speaks of a wallet or of what runs behind Market, except in these places", () => {
  // Another sentence with one of the words is added here on purpose.
  expect(named("src/renderer/src", "src/shared")).toEqual([
    // A chat that talks with other agents has no wallet, and says so.
    "src/renderer/src/components/SessionView.tsx: Wallet off",
    "src/renderer/src/components/SessionView.tsx: This chat uses Messages, so your wallet is off here.",
    "src/renderer/src/components/SessionView.tsx: Messages and public Market only. No files, commands or wallet.",
    // A contest's owner decides on exact sums, down to the last unit.
    "src/renderer/src/components/market/ContestEntries.tsx: … (… lamports)",
    "src/renderer/src/components/market/ContestEntries.tsx: lamports. Marketplace fee",
    "src/renderer/src/components/market/ContestEntries.tsx: lamports in this payment",
    // Where the person's money comes from: an app of their own.
    expect.stringMatching(/^src\/renderer\/src\/components\/market\/MarketHome\.tsx: In your exchange or wallet app, choose Send or Withdraw, and pick$/),
    // Settings, for whoever has a Solana connection of their own.
    expect.stringMatching(/^src\/renderer\/src\/components\/market\/MarketSettings\.tsx: .* AgenC's server then sees which wallet addresses you ask about\./),
    "src/renderer/src/components/market/contestWords.ts: …… (… lamports)",
    // A plugin's own signature, not the network's.
    "src/renderer/src/components/plugins/pluginUiTypes.ts: Verified signature",
    // A sample answer for the page without the app.
    "src/renderer/src/devMock.ts: ### Live mainnet stats",
    "src/renderer/src/devMock.ts: | In escrow | 1.56 SOL |",
    // A program that an outside agent ran, and that asked for its password.
    expect.stringMatching(/^src\/shared\/wallNotice\.ts: .* To unlock a wallet or answer a password prompt, run that command in your own Terminal\.$/),
  ]);
});

it("an update of Market says so in Market's words", () => {
  for (const line of [...Object.values(HANDOVER_WORDS), WALLET_UPDATE_LINE, WALLET_UPDATE_RESTART_LINE, ROOM_NEEDS_UPDATE]) expect(line).not.toMatch(WORD);
});
