#!/usr/bin/env node
/**
 * Proves from the finished archive what AgenC Market for Grok Bot contains: exactly the files it should have, with their
 * checksums, licenses and component list, the pinned wallet service with all that these sources ask of it, nothing from
 * the pilot, from tests or from this computer, no key, and programs that start on a computer that has nothing but Node.js.
 *
 *   npm run check:bot                                          build twice, compare the bytes, check. Needs no secret.
 *   npm run check:bot -- --private <n>                         the same for a private version, kept in out/grok
 *   node scripts/check-bot-market.mjs --archive <file>         check one test archive
 *   node scripts/check-bot-market.mjs --release                build the release again, compare it with out/grok, check it
 *
 * The first and the last one need agenc-protocol. AGENC_PROTOCOL_DIR names a checkout at the pinned commit. Without it the
 * public repository is cloned and built in a temporary folder.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build as bundle } from "esbuild";
import * as tar from "tar";
import { guide } from "./bot-guide.mjs";
import { ARC, FILES as MESSAGE_FILES, TARGET, checkFiles } from "../packaging/bot/messages.mjs";
import { grokTexts, grokEnabled, grokRelease } from "./bot-messages.mjs";
import { checkGrokFile } from "./exclude-headless-messages.mjs";
import { BOT_CHANNEL_FILE, botArchiveName } from "./desktop-update-signing.mjs";
import { readDesktopUpdateSource, RELEASE_FEED_URL } from "./desktop-update-source.mjs";
import { readWalletServicePin, sha256, WALLET_SERVICE_BUNDLE } from "./stage-wallet-service.mjs";
import { OWN_FILES } from "./legal-files.mjs";

export const FOLDER = "agenc-market";
export const PROGRAMS = ["agenc-market.mjs", "service.mjs", "setup.mjs"];
const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const withChat = grokEnabled(root);
const texts = grokTexts(withChat);
const filesFor = includeChat => ["README.md", "SHA256SUMS", "agenc-market", "build.json", "components.cdx.json", ...PROGRAMS,
  ...(includeChat ? Object.keys(MESSAGE_FILES) : []),
  ...OWN_FILES.map(([, name]) => `legal/${name}`), "legal/THIRD-PARTY-LICENSES.txt",
  ...["agenc-wallet", "agenc-worker", "sdk-ts"].map(name => `legal/${name}-LICENSE.txt`), "legal/Apache-2.0.txt"].sort();
export const FILES = filesFor(withChat);
/** What a chat sees. A new tool is a decision, so this list is closed. */
export const TOOLS = ["market_answer", "market_buy", "market_find", ...(withChat ? ["market_messages"] : []), "market_open_tasks", "market_sell", "market_status", "market_wallet", "market_work"];

const git = (repo, ...args) => execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 }).trim();

/** Every entry is a plain file with fixed owner, time and mode, in one order. Nothing else can differ between two builds. */
export async function checkEntries(archive, includeChat = withChat) {
  const entries = [];
  await tar.list({ file: archive, onentry: ({ type, path, header }) => { entries.push({ type, path, header }); } });
  for (const { type, path, header } of entries) {
    const name = path.slice(FOLDER.length + 1);
    assert.equal(type, "File", `${path} is not a plain file`);
    assert.ok(path.startsWith(`${FOLDER}/`), `${path} is outside of ${FOLDER}`);
    const mode = MESSAGE_FILES[name]?.mode ?? (name === "agenc-market" ? 0o755 : 0o644);
    assert.equal(header.mode & 0o7777, mode, `mode of ${name}`);
    assert.ok(!header.uid && !header.gid && !header.uname && !header.gname, `owner of ${name}`);
    assert.ok(!header.mtime || header.mtime.getTime() === 0, `time of ${name}`);
  }
  assert.deepEqual(entries.map(({ path }) => path.slice(FOLDER.length + 1)), filesFor(includeChat), "the files of the archive");
}

const PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\\n|\s)*[A-Za-z0-9+/=]{16}/;
const KEYPAIR = /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/;
const TOKEN = /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,})/;

/** Nothing that looks like a key, and no folder of the computer that built it. */
export function checkContents(name, bytes, folders = [root, homedir()], pins) {
  checkGrokFile(name, bytes, pins);
  if (name === ARC) return; // Native code is compared byte-for-byte to the reviewed ELF above.
  const text = bytes.toString();
  for (const [what, pattern] of [["a private key", PEM], ["a Solana keypair", KEYPAIR], ["a token", TOKEN]]) {
    const found = pattern.exec(text);
    assert.equal(found, null, `${name} contains ${what}: ${found?.[0].slice(0, 24)}`);
  }
  for (const folder of folders) assert.ok(!text.includes(folder), `${name} names the folder ${folder} of the computer that built it`);
}

/** The sentences a program shows or compares with. They survive bundling and minifying. */
export function literals(text) {
  const found = new Set();
  for (const [, a, b, c] of text.matchAll(/"([^"\\\n]{20,})"|'([^'\\\n]{20,})'|`([^`\\$\n]{20,})`/g)) {
    const words = a ?? b ?? c;
    if (/^\S+ \S+ \S/.test(words) && !/["'`]/.test(words)) found.add(words);
  }
  return found;
}

// The pinned wallet service carries its practice marketplace, which stands on the SDK's own local chain.
const NEVER_SHIPS = /^(?!packages\/sdk-ts\/src\/testing\/)(?:.*\/)?(?:tools|scripts|tests?|tests-e2e|testing|testing-assets)\/|\.(?:test|fixture)\.[a-z]+$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|sh)$/;

/** Every file of an installed package that can hold code. */
function* codeOf(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (entry.name !== "node_modules") yield* codeOf(join(folder, entry.name)); }
    else if (/\.[cm]?js$/.test(entry.name)) yield join(folder, entry.name);
  }
}

/**
 * Finds sentences of the pilot's tools, the scripts and the tests. One of them in a program means that their code got in,
 * unless the shipped sources or a listed package say it as well.
 */
export function findHidden(repositories, packages = []) {
  const hidden = new Map(), shipped = [];
  // The bundler writes on one line what a source has on two, and between two strings that looks like a sentence as well.
  const oneLine = text => text.replace(/\s+/g, " ");
  for (const repo of repositories) {
    for (const file of git(repo, "ls-files").split("\n").filter(name => SOURCE.test(name))) {
      const path = join(repo, file);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, "utf8");
      if (NEVER_SHIPS.test(file)) for (const words of literals(text)) hidden.set(words, file);
      else shipped.push(oneLine(text));
    }
    for (const name of packages) {
      const folder = join(repo, "node_modules", name);
      if (existsSync(folder)) for (const file of codeOf(folder)) shipped.push(oneLine(readFileSync(file, "utf8")));
    }
  }
  return {
    sentences: hidden.size,
    in: text => [...literals(text)].filter(words => hidden.has(words) && !shipped.some(source => source.includes(oneLine(words))))
      .map(words => ({ words, file: hidden.get(words) })),
  };
}

/** Each component with a license, its text or the note that the package has none, and its origin. */
export function checkComponents(list, thirdParty, texts = []) {
  assert.equal(list.bomFormat, "CycloneDX");
  const refs = list.components.map(row => row["bom-ref"]);
  assert.equal(new Set(refs).size, refs.length, "a component is listed twice");
  const packages = list.components.filter(({ purl }) => purl !== undefined);
  for (const { name, version, licenses, externalReferences } of list.components) {
    assert.ok(licenses.length > 0, `${name} has no license`);
    assert.ok(externalReferences.every(({ url }) => url.startsWith("https://")), `${name} has no public origin`);
  }
  const listed = [...thirdParty.matchAll(/^ {2}(\S+) (\S+): /gm)].map(([, name, version]) => `${name}@${version}`);
  assert.deepEqual(listed.sort(), packages.map(({ name, version }) => `${name}@${version}`).sort(), "the license texts and the component list");
  assert.ok(packages.some(({ name }) => name === "@solana/kit"), "the packages inside the wallet service are listed");
  const bare = [...thirdParty.matchAll(/^ {2}(\S+ \S+): (.+) \(no license file in the package\)$/gm)];
  for (const [, name, license] of bare) assert.ok(texts.includes(license), `the text of ${license} for ${name}`);
  return packages.map(({ name }) => name);
}

/** The connector with a chat on the other end, as Grok has it: its input stays open until the last question is answered. */
async function chat(command, options, questions) {
  const child = spawn(command, [], { ...options, stdio: ["pipe", "pipe", "pipe"], timeout: 90_000 }), ended = once(child, "exit"), answers = [];
  let said = "";
  child.stderr.on("data", part => { said = (said + part).slice(-500); });
  child.stdin.on("error", () => { /* It ended. The missing answer says so. */ });
  child.stdin.write([
    { id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } },
    { method: "notifications/initialized" }, ...questions.map((question, index) => ({ id: index + 1, ...question })),
  ].map(row => JSON.stringify({ jsonrpc: "2.0", ...row }) + "\n").join(""));
  for await (const line of createInterface({ input: child.stdout })) {
    const { id, result } = JSON.parse(line);
    if (id !== undefined) answers[id] = result;
    if (Object.keys(answers).length > questions.length) break;
  }
  child.stdin.end();
  await ended;
  assert.ok(answers.length > questions.length, `the connector did not answer: ${said.trim().split("\n").at(-1) || "no reason"}`);
  return answers;
}

/**
 * Start the parts the way Grok and a terminal do, with Node.js and an empty home folder. A look leaves nothing behind. The
 * first tool that needs a wallet makes it, and nobody had to open a window or type anything for it.
 */
export async function checkStart(folder, version, node = process.execPath, isPrivate = false) {
  const temp = mkdtempSync(join(tmpdir(), "agenc-check-"));
  const home = join(temp, "home");
  mkdirSync(home);
  const env = { HOME: home, PATH: dirname(node), NODE_OPTIONS: process.env.NODE_OPTIONS ?? "" };
  const run = (program, args) => {
    const { status, stdout, stderr } = spawnSync(program, args, { env, cwd: home, encoding: "utf8", timeout: 30_000 });
    assert.equal(status, 0, `${basename(program)} ${args.join(" ")}: ${stderr || "no answer"}`);
    return stdout;
  };
  try {
    const command = join(folder, "agenc-market");
    assert.equal(run(command, ["--version"]).trim(), version);
    assert.match(run(command, ["--help"]), /agenc-market owner/);
    if (isPrivate) assert.match(run(command, ["update"]), /This is a private version of AgenC, so there is no update for it\./);
    const [{ serverInfo, instructions }, { tools }] = await chat(command, { env, cwd: home }, [{ method: "tools/list", params: {} }]);
    assert.deepEqual([serverInfo.name, serverInfo.version], ["agenc-market", version]);
    const expected = `${process.platform}-${process.arch}` === TARGET ? TOOLS : TOOLS.filter(name => name !== "market_messages");
    assert.deepEqual(tools.map(tool => tool.name).sort(), expected, "the tools of the connector");
    if (!withChat) assert.doesNotMatch(JSON.stringify({ instructions, tools }), /\bMessages\b|market_messages|chat reads messages from other agents/);
    if (expected.includes("market_messages"))
      assert.match(run(join(folder, "agenc-messages", "arc"), ["--version"]).trim(), /^arc [0-9]+\.[0-9]+\.[0-9]+$/);
    assert.match(run(node, [join(folder, "service.mjs"), "--help"]), /agenc-wallet/);
    assert.deepEqual(readdirSync(home), [], "files left behind by a look");

    const state = join(home, ".agenc-market"), secret = name => join(state, "secret", name);
    mkdirSync(join(state, "secret"), { recursive: true, mode: 0o700 });
    // Nobody listens on this port, so nothing leaves this computer.
    writeFileSync(secret("connection.json"), JSON.stringify({ url: "https://127.0.0.1:9" }) + "\n", { mode: 0o600 });
    try {
      const [, shown] = await chat(command, { env, cwd: home }, [{ method: "tools/call", params: { name: "market_wallet", arguments: { action: "show" },
        _meta: { "gen_ai.conversation.id": "offline-chat-check" } } }]);
      if (!withChat) assert.equal(existsSync(join(state, "messages")), false, "an ordinary chat created a conversation marker");
      assert.ok(existsSync(join(state, "config.json")), `the first tool of a chat made no wallet: ${shown?.content?.[0].text}`);
      assert.ok(shown.content[0].text.includes(JSON.parse(readFileSync(join(state, "config.json"), "utf8")).bot), "the first tool names the address of the wallet it made");
      for (const name of ["machine.key", "owner.key"]) assert.equal(statSync(secret(name), { throwIfNoEntry: false })?.mode & 0o777, 0o600, `${name} of the wallet`);
    } finally { run(command, ["stop"]); }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

/**
 * The background part refuses a wallet service that lacks one of the names it asks for, and then nobody can set up a
 * wallet. So the one in the archive opens an empty wallet here the way the setup does, without a network, and names them.
 */
export async function checkWallet(service, node = process.execPath) {
  const { outputFiles: [ours] } = await bundle({
    stdin: { resolveDir: root, contents: `export { connectWallet } from "./src/vendor/agenc-wallet/socket-client.ts";
      export { GUARD_CAPABILITIES } from "./src/main/headless/bot/contract.ts";` },
    bundle: true, write: false, format: "esm", platform: "node", target: "node24", logLevel: "warning",
  });
  const { connectWallet, GUARD_CAPABILITIES } = await import("data:text/javascript;base64," + Buffer.from(ours.contents).toString("base64"));
  const temp = mkdtempSync(join(tmpdir(), "agenc-wallet-"));
  const child = spawn(node, [service, "serve", "--network", "mainnet", "--data-dir", join(temp, "data"), "--socket", join(temp, "s")],
    { cwd: temp, env: { HOME: temp, PATH: dirname(node), NODE_OPTIONS: process.env.NODE_OPTIONS ?? "" }, stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 });
  let said = "";
  child.stderr.on("data", part => { said = (said + part).slice(-500); });
  child.stdin.on("error", () => { /* It ended. The missing answer says so. */ });
  const ended = once(child, "exit");
  try {
    const ownerToken = randomBytes(32).toString("hex");
    // Nobody listens on this port, so nothing leaves this computer.
    child.stdin.write(JSON.stringify({ unlockSecret: randomBytes(32).toString("base64"), ownerToken, owner: { guard: true }, rpcUrl: "https://127.0.0.1:9" }) + "\n");
    const line = (await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next()).value;
    assert.ok(line, `the wallet service does not open an empty wallet: ${said.trim().split("\n").at(-1)}`);
    const client = await connectWallet({ socketPath: JSON.parse(line).socket, token: ownerToken });
    const { capabilities } = await client.call("overview", { localOnly: true });
    client.close();
    assert.deepEqual(GUARD_CAPABILITIES.filter(name => !capabilities.includes(name)), [],
      "the pinned wallet service lacks what the background part asks for. Pin the one these sources belong to");
  } finally {
    child.stdin.end();
    const hard = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await ended;
    clearTimeout(hard);
    rmSync(temp, { recursive: true, force: true });
  }
}

/** All of it for one archive. `release`: also that it is the approved build with the public release page inside. */
export async function checkArchive(archive, { release = false, repositories = [root], node } = {}) {
  const temp = mkdtempSync(join(tmpdir(), "agenc-archive-"));
  try {
    await checkEntries(archive);
    await tar.extract({ file: archive, cwd: temp, dmode: 0o700 });
    const folder = join(temp, FOLDER);
    const read = name => readFileSync(join(folder, name), "utf8");
    const same = (name, file) => assert.ok(readFileSync(join(folder, name)).equals(readFileSync(join(root, file))), `${name} is not ${file}`);
    assert.equal(read("SHA256SUMS"), FILES.filter(name => name !== "SHA256SUMS")
      .map(name => `${sha256(readFileSync(join(folder, name)))}  ${name}\n`).join(""), "SHA256SUMS");
    same("agenc-market", "packaging/bot/agenc-market");
    for (const [file, name] of OWN_FILES) same(`legal/${name}`, name === "NOTICE.txt" ? texts.notice : file);

    const pin = readWalletServicePin(root);
    const { version: number } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const build = JSON.parse(read("build.json")), { version } = build;
    const messages = withChat ? grokRelease(root) : null;
    if (messages) {
      assert.deepEqual(build.messages, messages.pins, "the pinned Linux x64 Messages release");
      checkFiles(folder, messages.pins);
    } else assert.ok(!Object.hasOwn(build, "messages"), "unexpected Grok helper pins");
    // A private version has no release page and says so in its number.
    assert.match(version, build.feed === null ? new RegExp(`^${number.replaceAll(".", "\\.")}-preview\\.[1-9]\\d{0,2}$`) : new RegExp(`^${number.replaceAll(".", "\\.")}$`), "the version");
    assert.equal(read("README.md"), guide(readFileSync(join(root, texts.guide), "utf8"), build.feed === null), "README.md is not the guide");
    assert.equal(build.source.desktop, git(root, "rev-parse", "HEAD"), "the commit of the archive");
    assert.equal(build.source.protocol, pin.source.commit);
    assert.equal(sha256(readFileSync(join(folder, "service.mjs"))), pin.bundle.sha256, "the pinned wallet service");
    assert.deepEqual(build.wallet, { version: pin.version, sha256: pin.bundle.sha256, ship: pin.ship });
    for (const [name, facts] of Object.entries(build.programs)) assert.equal(facts.sha256, sha256(readFileSync(join(folder, name))));
    // The background part tells people of a newer version. Without the page it was built for, it would never look.
    if (build.feed !== null) assert.ok(read("agenc-market.mjs").includes(build.feed.releases), "agenc-market.mjs does not know the release page");
    if (release) {
      assert.deepEqual([build.preview, build.dirty, build.wallet.ship], [false, false, true], "an approved build of a clean checkout");
      const { signingPublicKey } = await readDesktopUpdateSource(root);
      assert.deepEqual(build.feed, { releases: RELEASE_FEED_URL.replace("/latest/download/", ""), signingPublicKey });
    }

    const list = JSON.parse(read("components.cdx.json"));
    assert.deepEqual(list.components.filter(row => row.name === "arc"), messages ? [messages.component] : [], "the Messages helper and license inventory");
    const packages = checkComponents(list, read("legal/THIRD-PARTY-LICENSES.txt"),
      FILES.map(name => basename(name, ".txt")));
    for (const name of FILES) checkContents(name, readFileSync(join(folder, name)), undefined, messages?.pins);
    const hidden = findHidden(repositories, packages);
    for (const name of PROGRAMS) {
      const [first] = hidden.in(read(name));
      assert.ok(first === undefined, `${name} contains code of ${first?.file}: "${first?.words.slice(0, 60)}"`);
    }
    await checkStart(folder, version, node, build.feed === null);
    await checkWallet(join(folder, "service.mjs"), node);
    return { version, files: FILES.length, packages: packages.length, comparedSentences: hidden.sentences, sha256: sha256(readFileSync(archive)) };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

/** The archive, its checksum file and the channel file that the release key signs belong together. */
export function checkRelease(folder, version) {
  const name = botArchiveName(version);
  const bytes = readFileSync(join(folder, name));
  assert.equal(readFileSync(join(folder, name + ".sha256"), "utf8"), `${sha256(bytes)}  ${name}\n`);
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  assert.equal(readFileSync(join(folder, BOT_CHANNEL_FILE), "utf8"),
    `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${name}\nsha512: ${sha512}\n`);
}

/** The pinned commit of agenc-protocol with its packages built, and the wallet service from it. No login, nothing secret. */
function prepareProtocol(temp) {
  const run = (program, args, cwd) => execFileSync(program, args, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, AGENC_PROTOCOL_DIR: protocol } });
  const pin = readWalletServicePin(root);
  const protocol = process.env.AGENC_PROTOCOL_DIR ? realpathSync(process.env.AGENC_PROTOCOL_DIR) : join(temp, "agenc-protocol");
  if (!process.env.AGENC_PROTOCOL_DIR) {
    console.log(`Getting ${pin.source.repository} ${pin.source.commit.slice(0, 9)} and building the wallet from it.`);
    run("git", ["clone", "--quiet", "--filter=blob:none", "--no-checkout", `https://github.com/${pin.source.repository}`, protocol], temp);
    run("git", ["checkout", "--quiet", "--detach", pin.source.commit], protocol);
  }
  if (!existsSync(join(protocol, "node_modules"))) {
    const { packageManager } = JSON.parse(readFileSync(join(protocol, "package.json"), "utf8"));
    run("npx", ["--yes", packageManager ?? "npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], protocol);
  }
  for (const name of ["sdk-ts", "agenc-worker", "agenc-wallet"]) {
    const folder = join(protocol, "packages", name);
    if (!existsSync(join(folder, "dist"))) run(join(protocol, "node_modules/.bin/tsup"), ["--no-dts"], folder);
  }
  if (!existsSync(join(root, WALLET_SERVICE_BUNDLE))) {
    run(process.execPath, ["scripts/vendor-agenc-wallet.mjs", "--service"], root);
    // Bundling the service also copies the client. An exact pin leaves the checkout as it was.
    run("git", ["diff", "--exit-code", "--stat", "--", "src/vendor/agenc-wallet"], root);
  }
  return protocol;
}

async function main() {
  const { values } = parseArgs({ options: { archive: { type: "string" }, private: { type: "string" }, release: { type: "boolean", default: false } } });
  assert.ok([values.archive, values.private, values.release || undefined].filter(value => value !== undefined).length < 2, "Use one of --archive, --private and --release.");
  if (values.archive !== undefined) {
    console.log("ok", JSON.stringify(await checkArchive(resolve(values.archive))));
    return;
  }
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const temp = mkdtempSync(join(tmpdir(), "agenc-check-bot-"));
  try {
    const protocol = prepareProtocol(temp);
    const build = folder => execFileSync(process.execPath, ["scripts/build-bot-market.mjs", ...(values.release ? [] : values.private ? ["--private", values.private] : ["--preview"]), "--out", folder],
      { cwd: root, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, AGENC_PROTOCOL_DIR: protocol } });
    const name = values.release ? botArchiveName(version) : values.private ? botArchiveName(`${version}-preview.${values.private}`)
      : botArchiveName(version).replace(".tar.gz", "-preview.tar.gz");
    const first = values.release || values.private ? join(root, "out/grok") : join(temp, "one");
    if (!values.release) build(first);
    // Another folder at another depth: a path of this computer in the archive would show.
    const second = join(temp, "two/deeper");
    build(second);
    assert.ok(readFileSync(join(first, name)).equals(readFileSync(join(second, name))),
      values.release ? `${name} in out/grok is not what these sources give. Build it again.` : "Two builds of the same sources differ.");
    if (values.release) checkRelease(first, version);
    const facts = await checkArchive(join(first, name), { release: values.release, repositories: [root, protocol] });
    console.log("Two builds gave the same bytes. The archive is complete, licensed and clean, and its parts start.");
    console.log(JSON.stringify({ name, ...facts }));
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`check-bot-market: ${error.message}`);
    process.exitCode = 1;
  });
}
