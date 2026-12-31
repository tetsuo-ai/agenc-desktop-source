/** Only sample inputs. No build, connector, network, service or native executable. */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as tar from "tar";
import { checkFiles } from "../packaging/bot/messages.mjs";
import { grokEnabled, grokFiles, grokInstaller, grokRelease } from "../scripts/bot-messages.mjs";
import { checkContents, checkEntries, FILES, FOLDER, TOOLS } from "../scripts/check-bot-market.mjs";
import { checkGrokConnectorInputs, checkGrokFile, checkHeadlessInputs, excludeHeadlessMessages, excludeWebMessages } from "../scripts/exclude-headless-messages.mjs";
import { elf } from "../scripts/messages-elf.fixture.mjs";
import { stageMessagesHelper } from "../scripts/stage-messages-helper.mjs";

const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const config = JSON.parse(readFileSync("packaging/messages-helper.json", "utf8"));
// This older connector only ships the direct descriptor.
const relay = Buffer.from(readFileSync("packaging/messages-relay.txt","utf8").replace(/^onion-.*\n/gm,""));
const arc = elf();
const licenses = Buffer.from(`agenc-relay-cli (linux-x64)\nSDK ${config.source.commit}\nServer ${config.source.serverCommit}\nSample licenses\n`);
const names = ["agenc-messages/arc", "agenc-messages/relay.txt", "legal/ARC-LICENSES.txt"];
const sample = { [names[0]!]: arc, [names[1]!]: relay, [names[2]!]: licenses };
let root: string, input: string;
function fixture(exe = arc, notices = licenses, ship = true) {
  const linux = { buildSha256: hash(exe), noticesSha256: hash(notices), descriptorSha256: hash(relay) };
  writeFileSync(join(root, "packaging/messages-helper.json"), JSON.stringify({ ...config, ship, unsigned: { "linux-x64": linux } }));
  writeFileSync(join(root, "packaging/messages-relay.txt"), relay);
  writeFileSync(join(input, "arc"), exe);
  writeFileSync(join(input, "ARC-LICENSES.txt"), notices);
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "grok-pack-"));
  input = join(root, "vendor/messages/linux-x64");
  mkdirSync(input, { recursive: true });
  mkdirSync(join(root, "packaging"));
  fixture();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("carries the exact Linux files, original LF, license inventory and tool, with no change to Desktop trimming", () => {
  const messages = grokRelease(root);
  expect(grokFiles(messages)).toEqual(sample);
  expect(messages.pins.descriptorSha256).toBe(hash(relay));
  expect(messages.component).toMatchObject({ name: "arc", version: config.source.commit, hashes: [{ alg: "SHA-256", content: hash(arc) }],
    licenses: [{ expression: "MIT OR Apache-2.0" }], properties: [{ name: "agenc:licenses", value: names[2] }] });
  expect(TOOLS.includes("market_messages")).toBe(config.grok);
  expect(FILES.filter((name: string) => /messages|ARC-LICENSES/.test(name))).toEqual(config.grok ? names : []);
  const resourcesDirectory = join(root, "app");
  mkdirSync(join(resourcesDirectory, "legal"), { recursive: true });
  writeFileSync(join(root, "packaging/tor.json"), JSON.stringify({ship:false}));
  const desktop = stageMessagesHelper({ projectRoot: root, target: "linux-x64", resourcesDirectory });
  expect(desktop.descriptor).toEqual(hash(relay.subarray(0, -1)));
  for (const target of ["snap", "win32-x64", "darwin-x64", "linux-arm64"])
    expect(stageMessagesHelper({ projectRoot: root, target, resourcesDirectory })).toBeNull();
});

it("takes the Grok switch only from the build and checks every file in a Market-only archive", () => {
  const pin = join(root, "packaging/messages-helper.json");
  for (const grok of [false, true]) {
    writeFileSync(pin, JSON.stringify({ ...config, grok }));
    expect(grokEnabled(root)).toBe(grok);
  }
  writeFileSync(pin, JSON.stringify({ ship: true }));
  expect(() => grokEnabled(root)).toThrow(/Grok channel/);
  for (const file of FILES.filter((name: string) => !names.includes(name))) {
    if (file !== "service.mjs" && file !== "legal/EULA.txt") expect(() => checkGrokFile(file, "Enable Messages")).toThrow();
    for (const text of ["market_messages", "agenc-messages/arc", "chat.agenc.ag", "relay.txt", "ARC-LICENSES.txt", "agenc-chat/1", "desktop_messages_receive"]) {
      expect(() => checkGrokFile(file, Buffer.from(text))).toThrow();
    }
  }
});

it("takes the terms of the official builds as they are, and the word Messages nowhere else", () => {
  const terms = readFileSync("EULA.md");
  expect(FILES).toContain("legal/EULA.txt");
  expect(() => checkGrokFile("legal/EULA.txt", terms)).not.toThrow();
  for (const file of ["README.md", "legal/NOTICE.txt", "legal/LICENSE.txt"]) expect(() => checkGrokFile(file, "Messages")).toThrow(/wording/);
});

it("rejects absent, unapproved, linked, altered, incorrectly licensed and wrong-target vendor inputs", () => {
  const files = () => grokFiles(grokRelease(root));
  for (const file of [join(input, "arc"), join(input, "ARC-LICENSES.txt"), join(root, "packaging/messages-relay.txt")]) {
    const bytes = readFileSync(file);
    writeFileSync(file, "changed");
    expect(files).toThrow(/SHA-256/);
    rmSync(file);
    expect(files).toThrow(/missing/);
    writeFileSync(file + ".other", bytes);
    symlinkSync(file + ".other", file);
    expect(files).toThrow(/unsafe/);
    rmSync(file);
    writeFileSync(file, bytes);
  }
  fixture(arc, licenses, false);
  expect(files).toThrow(/approved/);
  fixture(arc, Buffer.from("another target"));
  expect(files).toThrow(/licenses/);
  fixture(elf("2.39"));
  expect(files).toThrow(/glibc/);
  fixture(Buffer.from("not Linux"));
  expect(files).toThrow(/native/);
});

it("allows only the connector's reviewed imports and still rejects private IPC and misplaced helper content", () => {
  const { pins } = grokRelease(root);
  for (const name of ["src/main/messages/agentContext.ts", "src/main/messages/agentTools.ts", "src/main/messages/process.ts", "src/main/messages/reserved.ts",
    "src/main/headless/bot/messages/desk.ts", "src/main/headless/bot/messages/book.ts", "src/main/headless/bot/messages/privacy.ts", "src/main/headless/bot/messages/relay.ts", "packaging/messages-helper.json"]) {
    checkGrokConnectorInputs({ [name]: {} });
    expect(() => checkHeadlessInputs({ [name]: {} })).toThrow(/headless/);
  }
  for (const name of ["src/main/messages/window.ts", "src/shared/messages.ts", "src/preload/messages.ts", "src/renderer/src/messages/index.ts",
    "elsewhere/src/main/messages/process.ts", "src/main/messages/process.ts?raw", "agenc-messages/alias", "messages-pilot/arc"]) {
    expect(() => checkGrokConnectorInputs({ [name]: {} })).toThrow(/headless/);
  }
  const desk = "src/main/headless/bot/messages/desk.ts";
  const privacy = "src/main/headless/bot/messages/privacy.ts";
  const tools = "src/main/messages/agentTools.ts";
  const checks = ["src/main/messages/agentContext.ts", "src/main/messages/walletText.ts", "src/main/messages/reserved.ts"];
  checkGrokConnectorInputs({
    [desk]: { imports: [{ path: privacy }] },
    [privacy]: { imports: [{ path: tools }] },
    [tools]: { imports: checks.map(path => ({ path })) },
    ...Object.fromEntries(checks.map(path => [path, {}])),
  });
  for (const path of checks) {
    for (const owner of [desk, privacy, "src/main/headless/bot/connector.ts", "src/main/headless/bot/package/main.ts"])
      expect(() => checkGrokConnectorInputs({ [owner]: { imports: [{ path }] } })).toThrow(/import/);
    expect(() => checkGrokConnectorInputs({ [path + "?raw"]: {} })).toThrow(/headless/);
    expect(() => checkHeadlessInputs({ [path]: {} })).toThrow(/headless/);
  }
  expect(() => checkGrokConnectorInputs({ [desk]: { imports: [{ path: "src/main/messages/agentTools.ts" }] } })).toThrow(/import/);
  expect(() => checkGrokConnectorInputs({ "src/main/headless/bot/owner/main.ts": { imports: [{ path: desk }] } })).toThrow(/import/);
  checkGrokFile("agenc-market.mjs", "market_messages" + JSON.stringify(pins), pins);
  checkGrokFile("setup.mjs", JSON.stringify(pins), pins);
  expect(() => checkGrokFile("agenc-market.mjs", "market_messages", pins)).toThrow(/lacks/);
  expect(() => checkGrokFile("setup.mjs", "old setup", pins)).toThrow(/lacks/);
  for (const text of ["agenc:messagesOpen", "desktop_messages_send", "__ARC_PINS__", 'invoke("messages:request")', "AGENC-CHAT-INVITATION/1"]) {
    expect(() => checkGrokFile("agenc-market.mjs", text, pins)).toThrow(/headless/);
  }
  for (const [file, bytes] of Object.entries(sample)) {
    checkContents(file, bytes, [], pins);
    expect(() => checkContents(file, Buffer.from("changed"), [], pins)).toThrow(/SHA-256/);
    expect(() => checkGrokFile("extra/" + file, bytes, pins)).toThrow(/headless/);
    expect(() => excludeHeadlessMessages(file, bytes)).toThrow(/headless/);
    expect(() => excludeWebMessages.generateBundle({}, { asset: { type: "asset", fileName: file, source: bytes } })).toThrow(/headless/);
  }
  expect(() => checkGrokFile("setup.mjs", "market_messages", pins)).toThrow(/headless/);
  // The wallet encodes the optional public listing. The same file must still have no private helper.
  const listing = "agenc-messages:1:paper_kite:a_" + "k".repeat(22);
  checkGrokFile("service.mjs", Buffer.from(listing), pins);
  for (const other of ["agenc-messages", "agenc-messages/arc", "agenc-messages:2:", "market_messages", "agenc:messagesOpen"])
    expect(() => checkGrokFile("service.mjs", Buffer.from(listing + " " + other), pins)).toThrow(/headless/);
  expect(() => checkGrokFile("other.mjs", listing, pins)).toThrow(/headless/);
  expect(() => excludeHeadlessMessages("service.mjs", listing)).toThrow(/headless/);
  expect(() => checkGrokFile("service.mjs", "agenc-messages/arc", pins)).toThrow(/headless/);
  expect(() => checkGrokFile("agenc-market.mjs", relay, pins)).toThrow(/headless/);
  expect(() => excludeHeadlessMessages("host.mjs", "market_messages")).toThrow(/headless/);
});

it("keeps the Market inventory separate and checks the helper modes in the edition with Messages", async () => {
  const market = FILES.filter((name: string) => !names.includes(name));
  const both = [...market, ...names].sort();
  const folder = join(root, FOLDER), file = join(root, "fixture.tar.gz");
  for (const name of both) {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const mode = name === "agenc-market" ? 0o755 : name === names[0] ? 0o700 : names.includes(name) ? 0o600 : 0o644;
    writeFileSync(path, sample[name] ?? "example", { mode });
    chmodSync(path, mode);
  }
  const pack = async (files: string[], withChat = true) => {
    await tar.create({ cwd: root, portable: true, noMtime: true, noDirRecurse: true, gzip: true, file }, files.map(name => FOLDER + "/" + name));
    await checkEntries(file, withChat);
  };
  await pack(market, false);
  await expect(pack(both, false)).rejects.toThrow(/files of the archive/);
  await pack(both);
  checkFiles(folder, grokRelease(root).pins);
  await expect(pack(both.filter((name: string) => name !== names[2]))).rejects.toThrow(/files of the archive/);
  chmodSync(join(folder, names[0]!), 0o600);
  await expect(pack(both)).rejects.toThrow(/mode of agenc-messages/);
});

it("routes only the installer's checks through the template", () => {
  const project = resolve(".");
  let resolveImport: (args: { path: string, importer: string }) => { path: string } | undefined;
  grokInstaller(project).setup({ onResolve(_: object, callback: typeof resolveImport) { resolveImport = callback; } });
  const from = (file: string, path: string) => resolveImport({ importer: join(project, "src/main/headless/bot/package", file), path })?.path;
  const template = join(project, "packaging/bot/installer.mjs");
  expect(from("main.ts", "./computer.js")).toBe(template);
  expect(from("main.ts", "./tryParts.js")).toBe(template);
  expect(from("versions.ts", "./tryParts.js")).toBeUndefined();
  for (const file of ["setup.ts", "versions.ts"]) expect(from(file, "./packageTree.js")).toBe(template);
  expect(from("background.ts", "./packageTree.js")).toBeUndefined();
  expect(from("../connector.ts", "./computer.js")).toBeUndefined();
});

it("never includes Desktop onion lines even with the earlier Grok chat switch",async()=>{
  const {withOnion} = await import("../scripts/tor.fixture.mjs");
  const next = Buffer.from(withOnion(relay.toString()));
  const pins = {...grokRelease(root).pins,descriptorSha256:hash(next)};
  writeFileSync(join(root,"packaging/messages-relay.txt"),next);
  writeFileSync(join(root,"packaging/messages-helper.json"), JSON.stringify({...config,grok:true,unsigned:{"linux-x64":pins}}));
  expect(()=>grokFiles(grokRelease(root))).toThrow(/onion/);
  expect(()=>checkGrokFile(names[1],next,pins)).toThrow(/onion|headless/);
});
