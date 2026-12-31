/** The checks of the Grok archive have to notice what they are for. The archives here are made up, nothing is built. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import * as tar from "tar";
import { checkComponents, checkContents, checkEntries, checkStart, checkWallet, FILES, findHidden, FOLDER, TOOLS } from "./check-bot-market.mjs";

function folder(t) {
  const root = mkdtempSync(join(tmpdir(), "agenc-check-bot-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function write(root, name, text, mode = 0o644) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text, { mode });
}
async function pack(root, names = FILES, options = {}) {
  const file = join(root, "a.tar.gz");
  await tar.create({ cwd: root, portable: true, noMtime: true, noDirRecurse: true, gzip: true, file, ...options }, names.map(name => `${FOLDER}/${name}`));
  return file;
}
const modes = { "agenc-messages/arc": 0o700, "agenc-messages/relay.txt": 0o600, "legal/ARC-LICENSES.txt": 0o600, "agenc-market": 0o755 };
const all = root => { for (const name of FILES) write(root, `${FOLDER}/${name}`, name, modes[name] ?? 0o644); };

test("accepts exactly the expected plain files with fixed owner, time and mode", async t => {
  const root = folder(t);
  all(root);
  await checkEntries(await pack(root));
  for (const [file, mode] of Object.entries(modes)) {
    if (!FILES.includes(file)) continue;
    const path = join(root, FOLDER, file);
    // Portable tar strips group writes. Test a lost execute bit or an extra read bit instead.
    chmodSync(path, mode & 0o100 ? mode & ~0o100 : mode | 0o004);
    await assert.rejects(checkEntries(await pack(root)), /mode of/);
    chmodSync(path, mode);
  }
  await assert.rejects(checkEntries(await pack(root, FILES.slice(1))), /the files of the archive/);
  await assert.rejects(checkEntries(await pack(root, [...FILES].reverse())), /the files of the archive/);
  write(root, `${FOLDER}/tools/pilot.mjs`, "");
  await assert.rejects(checkEntries(await pack(root, [...FILES, "tools/pilot.mjs"])), /the files of the archive/);
  await assert.rejects(checkEntries(await pack(root, FILES, { noMtime: false, mtime: new Date(1e12) })), /time of README\.md/);
  await assert.rejects(checkEntries(await pack(root, FILES, { portable: false, noMtime: true })), /owner of README\.md/);
  rmSync(join(root, FOLDER, "build.json"));
  symlinkSync("README.md", join(root, FOLDER, "build.json"));
  await assert.rejects(checkEntries(await pack(root)), /build\.json is not a plain file/);
});

test("notices keys, tokens and folders of the computer that built it", () => {
  const fine = "A digest 0123456789abcdef and a list [1, 2, 3].";
  checkContents("a", fine, ["/home/builder"]);
  const key = "-----BEGIN " + "PRIVATE KEY-----\\n" + "MC4CAQAwBQYDK2VwBCIEIA";
  assert.throws(() => checkContents("a", `const key = "${key}"`, []), /a contains a private key/);
  assert.throws(() => checkContents("a", `[${Array(64).fill(7).join(",")}]`, []), /a contains a Solana keypair/);
  assert.throws(() => checkContents("a", "ghp" + "_1234567890abcdefghijkl", []), /a contains a token/);
  assert.throws(() => checkContents("a", "// /home/builder/src/a.ts", ["/home/builder"]), /a names the folder \/home\/builder/);
});

test("recognizes code of the pilot and of tests by its sentences, also after minifying", t => {
  const root = folder(t);
  write(root, "src/shipped.ts", 'say("Said by the program and by its test.");');
  write(root, "src/shipped.test.ts", 'say("Said by the program and by its test."); say("Only the test says this one.");');
  write(root, "tools/pilot/run.mjs", "const ask = 'The pilot asks for one fixed job.';");
  write(root, "node_modules/library/index.js", 'throw Error("The library says this as well.");');
  write(root, "tests/library.test.ts", 'expect("The library says this as well.");');
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "src", "tools", "tests"], { cwd: root });
  const hidden = findHidden([root], ["library"]);
  assert.deepEqual(hidden.in('a("Said by the program and by its test.");b("The library says this as well.")'), []);
  assert.deepEqual(hidden.in("a(`The pilot asks for one fixed job.`)"), [{ words: "The pilot asks for one fixed job.", file: "tools/pilot/run.mjs" }]);
  assert.equal(hidden.in('x="Only the test says this one."')[0].file, "src/shipped.test.ts");
});

test("does not take code that the source has on two lines for the code of a test", t => {
  const root = folder(t);
  write(root, "src/read.mjs", "throw refused\n  ? new RefusedError(`refused: ${why}`)\n  : new UnreachableStoreError(`away: ${why}`);\n");
  write(root, "src/read.test.mjs", 'const error = no ? new RefusedError("no") : new UnreachableStoreError("busy");\nsay("Only the test says this one.");\n');
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "src"], { cwd: root });
  const hidden = findHidden([root]);
  assert.deepEqual(hidden.in('e=n?new RefusedError("a") : new UnreachableStoreError("b")'), []);
  assert.equal(hidden.in('x="Only the test says this one."').length, 1);
});

test("wants a license, a public origin and a license text for every component", () => {
  const row = (name, version = "1.0.0") => ({ "bom-ref": `pkg:npm/${name}@${version}`, name, version, purl: `pkg:npm/${name}@${version}`,
    licenses: [{ license: { id: "MIT" } }], externalReferences: [{ type: "distribution", url: "https://registry.npmjs.org/a.tgz" }] });
  const list = components => ({ bomFormat: "CycloneDX", components });
  const texts = "Packages (2):\n\n  @solana/kit 1.0.0: MIT\n  zod 1.0.0: MIT\n";
  assert.deepEqual(checkComponents(list([row("@solana/kit"), row("zod")]), texts), ["@solana/kit", "zod"]);
  assert.throws(() => checkComponents(list([row("@solana/kit")]), texts), /the license texts and the component list/);
  assert.throws(() => checkComponents(list([row("@solana/kit"), { ...row("zod"), licenses: [] }]), texts), /zod has no license/);
  assert.throws(() => checkComponents(list([row("zod"), row("zod")]), texts), /listed twice/);
  const bare = texts.replace("zod 1.0.0: MIT", "zod 1.0.0: Apache-2.0 (no license file in the package)");
  assert.throws(() => checkComponents(list([row("@solana/kit"), row("zod")]), bare), /the text of Apache-2\.0 for zod 1\.0\.0/);
  checkComponents(list([row("@solana/kit"), row("zod")]), bare, ["Apache-2.0"]);
});

test("says why a wallet service does not open", async t => {
  const root = folder(t);
  write(root, "service.mjs", 'process.stderr.write("starting\\nThis copy is not complete.\\n"); process.exit(1);');
  await assert.rejects(checkWallet(join(root, "service.mjs")), /the wallet service does not open an empty wallet: This copy is not complete\./);
});

/** Stands in for the command: it offers the tools of `standin.json`, and `market_wallet` makes a wallet as told there. */
const COMMAND = `#!/usr/bin/env node
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs"), { dirname, join } = require("node:path");
const { tools, wallet, look, log } = JSON.parse(readFileSync(join(dirname(process.argv[1]), "standin.json"), "utf8"));
const [word] = process.argv.slice(2), home = process.env.HOME, state = join(home, ".agenc-market"), bot = "9".repeat(43);
appendFileSync(log, (word ?? "chat") + "\\n");
if (word === "--version") console.log("0.1.39");
else if (word === "--help") console.log("agenc-market owner");
else if (word === undefined) {
  if (look) writeFileSync(join(home, "left"), "");
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "tools/call" && wallet !== "none") {
      writeFileSync(join(state, "secret/machine.key"), "", { mode: 0o600 });
      writeFileSync(join(state, "secret/owner.key"), "", { mode: wallet === "open" ? 0o644 : 0o600 });
      writeFileSync(join(state, "config.json"), JSON.stringify({ bot }));
    }
    const result = method === "initialize" ? { serverInfo: { name: "agenc-market", version: "0.1.39" } } : method === "tools/list" ? { tools: tools.map(name => ({ name })) }
      : { content: [{ type: "text", text: wallet === "none" ? "AgenC is not set up on this computer yet." : "The bot's wallet on Solana is " + (wallet === "silent" ? "there." : bot) }] };
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
}
`;

test("wants the tools of the chat, no trace of a look, and a wallet with its two private keys from the first tool", async t => {
  const standIn = setting => {
    const root = folder(t), log = join(root, "log");
    write(root, "agenc-market", COMMAND, 0o755);
    if (TOOLS.includes("market_messages")) write(root, "agenc-messages/arc", '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "arc 0.1.0"\n', 0o700);
    write(root, "service.mjs", 'console.log("agenc-wallet");');
    const tools = process.platform === "linux" && process.arch === "x64" ? TOOLS : TOOLS.filter(name => name !== "market_messages");
    write(root, "standin.json", JSON.stringify({ tools, wallet: "whole", look: false, log, ...setting }));
    return { root, said: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
  };
  const good = standIn({});
  await checkStart(good.root, "0.1.39");
  // Whatever runs in the background is ended again.
  assert.deepEqual(good.said(), ["--version", "--help", "chat", "chat", "stop"]);
  for (const [setting, reason] of [
    [{ tools: TOOLS.filter(name => name !== "market_answer") }, /the tools of the connector/], [{ look: true }, /files left behind by a look/],
    [{ wallet: "none" }, /the first tool of a chat made no wallet: AgenC is not set up/], [{ wallet: "silent" }, /names the address of the wallet it made/],
    [{ wallet: "open" }, /owner\.key of the wallet/],
  ]) await assert.rejects(checkStart(standIn(setting).root, "0.1.39"), reason);
});
