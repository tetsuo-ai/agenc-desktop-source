/** Under which conditions the Grok package is built as a release. A small copy of the repository with its own origin is enough. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const source = resolve(import.meta.dirname, "..");

test("Market-only builds have the same tools and file inventory as 0.1.48", async t => {
  const { grokEnabled } = await import("./bot-messages.mjs");
  const { FILES, TOOLS, checkContents } = await import("./check-bot-market.mjs");
  if (grokEnabled(source)) return t.skip("Building the edition with Messages");
  assert.equal(FILES.length, 16);
  assert.deepEqual(TOOLS, ["market_answer", "market_buy", "market_find", "market_open_tasks", "market_sell", "market_status", "market_wallet", "market_work"]);
  for (const file of FILES) {
    assert.doesNotMatch(file, /messages|arc|relay/i);
    assert.throws(() => checkContents(file, "market_messages", []), /headless/);
  }
});

test("a release needs a clean origin/main, an approved wallet and that wallet's bytes", t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "agenc-build-bot-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "desktop"), origin = join(temp, "origin.git");
  for (const name of ["package.json", "packaging", "scripts"]) cpSync(join(source, name), join(root, name), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(root, "node_modules"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "pipe" });
  const pin = ship => {
    const file = join(root, "packaging/wallet-service.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ship }, null, 2) + "\n");
  };
  const refused = (reason, args = [], env = {}) => {
    const { status, stderr } = spawnSync(process.execPath, ["scripts/build-bot-market.mjs", ...args],
      { cwd: root, encoding: "utf8", env: { ...process.env, AGENC_PROTOCOL_DIR: temp, AGENC_ALLOW_NON_MAIN_BUILD: "", ...env } });
    assert.notEqual(status, 0);
    assert.match(stderr, reason);
  };
  execFileSync("git", ["init", "-q", "--bare", origin]);
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, ".gitignore"), "node_modules\nout/\n");
  git("remote", "add", "origin", origin);
  pin(false);
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  git("push", "-q", "origin", "main");
  refused(/Review and approve the pinned service before releasing/);
  refused(/A release always gets the public release page and the release key/, ["--feed", "feed.json"]);
  pin(true);
  refused(/the working tree has 1 uncommitted change/);
  git("commit", "-q", "-a", "-m", "two");
  refused(/the checkout is not origin\/main/);
  // The switch for throwaway installers does not reach this build.
  refused(/the checkout is not origin\/main/, [], { AGENC_ALLOW_NON_MAIN_BUILD: "1" });
  git("push", "-q", "origin", "main");
  refused(/no wallet service at vendor\/agenc-wallet-service\.mjs/);
});
