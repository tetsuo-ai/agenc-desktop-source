import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkArcTarget, excludeMessages, helperManifest, messagesPilot, verifyAppleSignature } from "../../../scripts/messages-pilot.js";
import { appSwitchesRecord, assertReleaseAppSwitches } from "../../../scripts/plan-paid-jobs.mjs";

const require = createRequire(import.meta.url);
const pin = JSON.parse(readFileSync("packaging/messages-helper.json", "utf8"));
const here = `${process.platform}-${process.arch}`;
const shipped = pin.ship && ["darwin-arm64", "linux-x64"].includes(here) &&
  !(existsSync(".public-source") && !existsSync(`vendor/messages/${here}/arc`));
// Evaluate the project's config only. No bundling, native runtime or job room is needed.
vi.mock("electron-vite", () => ({ defineConfig: (config: unknown) => config, externalizeDepsPlugin: () => null }));
vi.mock("../../../scripts/build-job-room.mjs", () => ({ readPins: () => ({ pins: {} }) }));

async function configFor(root: string) {
  vi.resetModules();
  vi.doMock("../../../scripts/messages-pilot.js", () => ({ excludeMessages, messagesPilot: () => messagesPilot(root) }));
  try {
    return (await import("../../../electron.vite.config.js")).default;
  } finally {
    vi.doUnmock("../../../scripts/messages-pilot.js");
  }
}
const digest = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");
const encoded = (n: number) => Buffer.alloc(n, 1).toString("base64url");
const tls = "dns-tls-spki-sha256=" + encoded(32);
const key = "account-service-public-key=" + encoded(1216);
const descriptor = [
  "AGENC-CHAT-CONNECT/1", "network-id=" + encoded(32), "server-name=hub.example",
  "dns-endpoint=chat.example:6697", tls, key, "",
].join("\n");

function header(platform: string, arch: string) {
  // Synthetic header only. No actual helper or public key is needed or executed.
  const bytes = Buffer.alloc(96);
  if (platform === "linux") {
    bytes.write("7f454c46020101", "hex");
    bytes.writeUInt16LE(3, 16);
    bytes.writeUInt16LE(arch === "x64" ? 62 : 183, 18);
    bytes.writeBigUInt64LE(4096n, 24);
  } else {
    bytes.writeUInt32LE(0xfeedfacf);
    bytes.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
    bytes.writeUInt32LE(2, 12);
    bytes.writeUInt32LE(1, 16);
    bytes.writeUInt32LE(32, 20);
  }
  return bytes;
}

afterEach(() => vi.unstubAllEnvs());

it("has no native messaging path by default, even with other test switches", () => {
  vi.stubEnv("AGENC_ALLOW_NON_MAIN_BUILD", "1");
  for (const value of [undefined, "", "0", "true", "1 "]) {
    vi.stubEnv("AGENC_MESSAGES_PILOT", value);
    expect(messagesPilot("unused")).toBeNull();
  }
});

it("puts Messages into a standard bundle only with the release switch and rejects private IPC or assets without it", async () => {
  vi.stubEnv("AGENC_MESSAGES_PILOT", undefined);
  vi.stubEnv("AGENC_TEST_CDP", undefined);
  const { main, preload, renderer } = await configFor("unused");
  const pins = JSON.parse(main?.define?.__ARC_PINS__);
  expect(pins?.arc ?? null).toBe(shipped ? pin.unsigned[here].buildSha256 : null);
  expect(main?.define?.__MESSAGES_RELEASE__).toBe(String(shipped));
  expect(preload?.define?.__MESSAGES_PILOT__).toBe(String(shipped));
  for (const target of [preload, renderer]) expect("messages" in (target?.build?.rollupOptions?.input as object)).toBe(shipped);
  for (const target of [main, preload, renderer]) expect(target?.plugins?.includes(excludeMessages)).toBe(!shipped);
  const guard = excludeMessages.generateBundle as (output: object, bundle: object) => void;
  guard({}, { index: { type: "chunk", fileName: "index.js", code: "ordinary entry" } });
  for (const [fileName, code] of [["index.js", "agenc:messagesOpen"], ["index.cjs", 'invoke("messages:request")'],
    ["messages.html", ""], ["messages.cjs", ""], ["messages-assets/arc", ""]]) {
    expect(() => guard({}, { entry: { type: "chunk", fileName, code } })).toThrow("standard");
  }
});

it("requires both opt-ins and refuses development and injected debugging ports before reading inputs", () => {
  vi.stubEnv("AGENC_MESSAGES_PILOT", "1");
  vi.stubEnv("AGENC_TEST_CDP", "1");
  vi.stubEnv("AGENC_ALLOW_NON_MAIN_BUILD", undefined);
  expect(() => messagesPilot("unused")).toThrow("isolated");
  vi.stubEnv("AGENC_ALLOW_NON_MAIN_BUILD", "1");
  for (const name of ["REMOTE_DEBUGGING_PORT", "V8_INSPECTOR_PORT", "V8_INSPECTOR_BRK_PORT"]) {
    vi.stubEnv(name, "1");
    expect(() => messagesPilot("unused")).toThrow("debugging");
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("NODE_ENV_ELECTRON_VITE", "development");
  expect(() => messagesPilot("unused")).toThrow("development");
});

it("only accepts native executable headers for the corresponding Desktop target", () => {
  for (const [platform, arch] of [["linux", "x64"], ["darwin", "arm64"], ["darwin", "x64"]]) {
    const bytes = header(platform, arch);
    checkArcTarget(bytes, platform, arch);
    expect(() => checkArcTarget(bytes, platform, arch === "x64" ? "arm64" : "x64")).toThrow("native");
    expect(() => checkArcTarget(bytes, "win32", arch)).toThrow("native");
    expect(() => checkArcTarget(bytes.subarray(0, 20), platform, arch)).toThrow("native");
    expect(() => checkArcTarget(bytes, platform === "linux" ? "darwin" : "linux", arch)).toThrow("native");
  }
});

const supported = process.platform === "darwin" || (process.platform === "linux" && process.arch === "x64");
it("requires the approved Developer ID team and strict Apple verification", () => {
  const run = vi.fn();
  expect(() => verifyAppleSignature("arc", "invalid", run)).toThrow("Team ID");
  expect(run).not.toHaveBeenCalled();
  for (const status of [null, 1]) {
    run.mockReturnValueOnce({ status });
    expect(() => verifyAppleSignature("arc", "ABC1234567", run)).toThrow("signature");
  }
  run.mockReturnValueOnce({ status: 0 });
  verifyAppleSignature("arc", "ABC1234567", run);
  const [tool, args] = run.mock.calls[0]!;
  expect(tool).toBe("/usr/bin/codesign");
  expect(args).toEqual(["--verify", "--strict", "--all-architectures",
    expect.stringMatching(/anchor apple generic.*100\.6\.1\.13.*subject\.OU.*ABC1234567/), "arc"]);
});

describe.runIf(supported)("private staging", () => {
  let root: string, input: string, arc: string, relay: string;
  const helper = header(process.platform, process.arch);
  function approveDescriptor(value: string) {
    writeFileSync(relay, value, { mode: 0o600 });
    vi.stubEnv("AGENC_RELAY_SHA256", digest(value));
  }

  beforeEach(() => {
    root = mkdtempSync(join(process.cwd(), ".messages-test-"));
    input = join(root, "build/messages-pilot");
    arc = join(input, "arc");
    relay = join(input, "relay.txt");
    mkdirSync(input, { recursive: true, mode: 0o700 });
    vi.stubEnv("AGENC_MESSAGES_PILOT", "1");
    vi.stubEnv("AGENC_ALLOW_NON_MAIN_BUILD", "1");
    vi.stubEnv("AGENC_TEST_CDP", undefined);
    vi.stubEnv("AGENC_ARC_MANIFEST_SHA256", undefined);
    vi.stubEnv("AGENC_ARC_SHA256", digest(helper));
    writeFileSync(arc, helper, { mode: 0o700 });
    approveDescriptor(descriptor);
  });
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  // With the release switch on, every build takes the reviewed files of the release and never a private one.
  it.skipIf(shipped).each([false, true])("binds the private entries, pins and both throwaway records to test CDP = %s", async testCdp => {
    vi.stubEnv("AGENC_TEST_CDP", testCdp ? "1" : "0");
    const { main, preload, renderer } = await configFor(root);
    expect(JSON.parse(main?.define?.__ARC_PINS__)).toEqual(messagesPilot(root)?.pins);
    expect(main?.define?.__AGENC_TEST_CDP__).toBe(JSON.stringify(testCdp));
    expect(preload?.define?.__MESSAGES_PILOT__).toBe("true");
    expect(preload?.build?.rollupOptions?.input).toHaveProperty("messages", "src/preload/messages.ts");
    expect(renderer?.build?.rollupOptions?.input).toHaveProperty("messages", resolve("src/renderer/messages.html"));
    for (const target of [main, renderer]) {
      const plugins = target?.plugins as { name: string; generateBundle(): void }[];
      const record = plugins.find(p => p?.name === "agenc:build-switches")!;
      record.generateBundle.call({ emitFile: ({ source }: { source: string }) => {
        expect(JSON.parse(source)).toMatchObject({ testBuild: true, testCdp });
      } });
    }
  });

  it("requires independent raw pins before validating or trimming the exact reviewed bytes", () => {
    for (const [name, data] of [["AGENC_ARC_SHA256", helper], ["AGENC_RELAY_SHA256", descriptor]] as const) {
      vi.stubEnv(name, undefined);
      expect(() => messagesPilot(root)).toThrow("approved");
      vi.stubEnv(name, digest("wrong"));
      expect(() => messagesPilot(root)).toThrow("Unexpected");
      vi.stubEnv(name, digest(data));
    }
    vi.stubEnv("AGENC_RELAY_SHA256", digest(descriptor.trim()));
    expect(() => messagesPilot(root)).toThrow("Unexpected");
    approveDescriptor(descriptor);
    expect(messagesPilot(root)?.pins).toEqual({ arc: digest(helper), descriptor: digest(descriptor.trim()) });
    writeFileSync(arc, "script");
    vi.stubEnv("AGENC_ARC_SHA256", digest("script"));
    expect(() => messagesPilot(root)).toThrow("native");
  });

  it("allows the operator's optional paired onion fields alongside pinned direct DNS", () => {
    const onion = "onion-endpoint=" + "a".repeat(56) + ".onion:443\nonion-tls-spki-sha256=" + encoded(32);
    const full = descriptor.replace(key, onion + "\n" + key);
    approveDescriptor(full);
    expect(messagesPilot(root)?.pins.descriptor).toBe(digest(full.trim()));
  });

  it("refuses invitations, nonpublic lines and malformed descriptors even with matching input digests", () => {
    for (const text of [
      "AGENC-CHAT-INVITATION/1\ninvitation=" + encoded(98) + "\n" + descriptor,
      descriptor + "invitation=private\n", descriptor + "extra=private\n", descriptor + "\n",
      descriptor.trim(), descriptor.replaceAll("\n", "\r\n"), descriptor.replace(key, key + "\0"),
      descriptor.replace(tls, tls + "\n" + tls), descriptor.replace(tls + "\n", ""),
      descriptor.replace(tls, tls.slice(0, -1) + "B"), descriptor.replace(key, key.slice(0, -1)),
      descriptor.replace("hub.example", "Hub.example"), descriptor.replace("chat.example", "user@chat.example"),
      descriptor.replace("6697", "06697"), descriptor.replace("6697", "65536"),
      descriptor.replace(key, "onion-tls-spki-sha256=" + encoded(32) + "\n" + key),
      descriptor.replace(tls + "\n" + key, key + "\n" + tls),
      "AGENC-CHAT-CONNECT/1\n" + tls + "\n",
    ]) {
      approveDescriptor(text);
      expect(() => messagesPilot(root)).toThrow(/^Provide a public, pinned ARC onboarding descriptor\.$/);
    }
    approveDescriptor("x".repeat(4097));
    expect(() => messagesPilot(root)).toThrow("Unsafe");
  });

  it("requires a private checkout and private, executable helper and descriptor inputs", () => {
    for (const [path, mode] of [[input, 0o755], [dirname(input), 0o777], [arc, 0o600], [arc, 0o4700],
      [relay, 0o644], [relay, 0o700]] as const) {
      const old = statSync(path).mode;
      chmodSync(path, mode);
      expect(() => messagesPilot(root)).toThrow("Unsafe");
      chmodSync(path, old);
    }
    writeFileSync(join(root, ".public-source"), "");
    expect(() => messagesPilot(root)).toThrow("private");
  });

  it.each(["build", "build/messages-pilot", "build/messages-pilot/arc", "build/messages-pilot/relay.txt"])(
    "refuses links at %s", name => {
      const path = join(root, name);
      renameSync(path, path + "-copy");
      symlinkSync(path + "-copy", path);
      expect(() => messagesPilot(root)).toThrow("Unsafe");
    },
  );

  it("refuses aliased input files", () => {
    linkSync(arc, join(root, "alias"));
    expect(() => messagesPilot(root)).toThrow("Unsafe");
  });

  function stage() {
    const pilot = messagesPilot(root)!;
    const out = join(root, "out/main");
    type Asset = { fileName: string; source: Buffer };
    const generated: Asset[] = [];
    const plugin = pilot.plugin as unknown as { generateBundle(): void; writeBundle(output: { dir: string }): void };
    plugin.generateBundle.call({ emitFile: (file: Asset) => generated.push(file) });
    expect(generated.map(item => item.fileName)).toEqual(["messages-assets/arc", "messages-assets/relay.txt"]);
    mkdirSync(join(out, "messages-assets"), { recursive: true, mode: 0o755 });
    for (const item of generated) writeFileSync(join(out, item.fileName), item.source, { mode: 0o600 });
    plugin.writeBundle({ dir: out });
    return out;
  }

  it("stages the checked snapshot with stable modes and only the runtime descriptor bytes", () => {
    const out = stage();
    expect(readFileSync(join(out, "messages-assets/arc"))).toEqual(helper);
    expect(readFileSync(join(out, "messages-assets/relay.txt"), "utf8")).toBe(descriptor.trim());
    expect(statSync(join(out, "messages-assets/arc")).mode & 0o777).toBe(0o755);
    expect(statSync(join(out, "messages-assets/relay.txt")).mode & 0o777).toBe(0o644);
  });

  function recordBuild() {
    mkdirSync(join(root, "packaging"));
    const config = "packaging/messages-helper.json";
    const pin = JSON.parse(readFileSync(config, "utf8"));
    const { source, targets } = pin;
    pin.ship = false; // The private test build refuses the pins of a release.
    const target = "linux-x64";
    const text = `agenc-relay-cli (${target})\nSDK ${source.commit}\nServer ${source.serverCommit}\nTest license\n`;
    const record = { schemaVersion: 1, source, target, triple: targets[target],
      buildSha256: digest(helper), noticesSha256: digest(text) };
    pin.unsigned[target] = { buildSha256: record.buildSha256, noticesSha256: record.noticesSha256 };
    writeFileSync(join(root, config), JSON.stringify(pin), { mode: 0o600 });
    writeFileSync(join(input, "ARC-LICENSES.txt"), text, { mode: 0o600 });
    writeFileSync(join(input, "build.json"), JSON.stringify(record), { mode: 0o600 });
    return { text, record };
  }

  it.runIf(process.platform === "linux")("rejects a matching local record when the source tree pins other bytes", () => {
    recordBuild();
    const file = join(root, "packaging/messages-helper.json");
    const pin = JSON.parse(readFileSync(file, "utf8"));
    pin.unsigned["linux-x64"].buildSha256 = digest("unreviewed");
    writeFileSync(file, JSON.stringify(pin));
    expect(() => helperManifest(root, null)).toThrow("pinned build");
  });

  it.runIf(process.platform === "linux")("requires independent approval for the exact target, source, binary and notices", () => {
    const { record } = recordBuild();
    const manifest = helperManifest(root, null);
    expect(helperManifest(root, null)).toEqual(manifest);
    expect(JSON.parse(manifest.toString())).toEqual({ ...record, team: null, sha256: digest(helper) });
    expect(() => messagesPilot(root)).toThrow("approved Messages manifest");
    const file = join(input, "helper.json");
    writeFileSync(file, manifest, { mode: 0o600 });
    vi.stubEnv("AGENC_ARC_MANIFEST_SHA256", digest("wrong"));
    expect(() => messagesPilot(root)).toThrow("Unexpected");
    vi.stubEnv("AGENC_ARC_MANIFEST_SHA256", digest(manifest));
    expect(messagesPilot(root)?.review?.manifest).toEqual(manifest);
    for (const change of [{ target: "darwin-arm64" }, { buildSha256: digest("other build") },
      { source: { ...record.source, commit: "a".repeat(40) } }]) {
      writeFileSync(join(input, "build.json"), JSON.stringify({ ...record, ...change }));
      expect(() => messagesPilot(root)).toThrow("pinned build");
    }
    writeFileSync(join(input, "build.json"), JSON.stringify(record));
    writeFileSync(join(input, "ARC-LICENSES.txt"), "changed");
    expect(() => messagesPilot(root)).toThrow("pinned build");
  });

  it.each([false, true])("keeps the normal builder closed and checks the private directory with CDP = %s", async testCdp => {
    vi.stubEnv("AGENC_TEST_CDP", testCdp ? "1" : "0");
    const reviewed = testCdp && process.platform === "linux" ? recordBuild() : null;
    if (reviewed) {
      const manifest = helperManifest(root, null);
      writeFileSync(join(input, "helper.json"), manifest, { mode: 0o600 });
      vi.stubEnv("AGENC_ARC_MANIFEST_SHA256", digest(manifest));
    }
    const out = stage();
    for (const target of ["preload", "renderer"]) mkdirSync(join(root, "out", target), { mode: 0o755 });
    writeFileSync(join(out, "index.js"), JSON.stringify(messagesPilot(root)?.pins));
    writeFileSync(join(root, "out/preload/messages.cjs"), "preload");
    writeFileSync(join(root, "out/renderer/messages.html"), "page");
    const record = appSwitchesRecord(true, testCdp, true);
    for (const target of ["main", "renderer"]) writeFileSync(join(root, "out", target, "build-switches.json"), record);
    copyFileSync("electron-builder.yml", join(root, "electron-builder.yml"));
    symlinkSync(resolve("scripts"), join(root, "scripts"), "dir");
    // Resolve only the configuration and file filters. No invocation of the packager or Electron.
    const { getConfig } = require("app-builder-lib/out/util/config/config.js");
    const { FileMatcher } = require("app-builder-lib/out/fileMatcher.js");
    const standard = await getConfig(root, "electron-builder.yml");
    const pilot = await getConfig(root, "scripts/messages-pilot-builder.cjs");
    const filter = (patterns: string[]) => {
      const matches = new FileMatcher(root, root, (s: string) => s, patterns).createFilter();
      return (name: string) => matches(join(root, name), { isDirectory: () => false });
    };
    const included = filter(pilot.files[0].filter);
    const isUnpacked = filter(pilot.asarUnpack);
    const normal = filter(standard.files[0].filter);
    for (const name of ["out/main/messages-assets/arc", "out/main/messages-assets/relay.txt",
      "out/preload/messages.cjs", "out/renderer/messages.html", "out/renderer/assets/messages-123.js",
      "out/renderer/assets/messages-456.css"]) {
      expect(normal(name), name).toBe(false);
      expect(included(name), name).toBe(true);
      expect(isUnpacked(name), name).toBe(name.startsWith("out/main/"));
    }
    expect(included("out/main/messages-assets/extra")).toBe(false);
    expect(included("build/messages-pilot/arc")).toBe(false);
    expect(included("out/main/index.js")).toBe(true);
    expect(isUnpacked("node_modules/node-pty/build/Release/pty.node")).toBe(true);
    expect(pilot.beforePack).toBe(standard.beforePack);
    expect(pilot.afterPack).toBeTypeOf("function");
    expect(pilot.mac.signIgnore).toEqual(standard.mac.signIgnore);
    const onAfterPack = vi.fn();
    const context = { arch: process.arch === "x64" ? 1 : 3, electronPlatformName: process.platform,
      targets: [{ name: "dir" }], packager: { config: pilot, info: { onAfterPack } } };
    pilot.afterExtract(context);
    expect(() => pilot.afterExtract({ ...context, arch: 4 })).toThrow("native");
    expect(() => pilot.afterExtract({ ...context, electronPlatformName: "win32" })).toThrow("native");
    expect(() => pilot.afterExtract({ ...context, targets: [{ name: "zip" }] })).toThrow("directory");
    const switches = join(out, "build-switches.json");
    writeFileSync(switches, appSwitchesRecord(true, !testCdp, true));
    expect(() => pilot.afterExtract(context)).toThrow("debugging");
    writeFileSync(switches, record);
    const resources = join(root, "resources");
    const unpacked = join(resources, "app.asar.unpacked/out/main/messages-assets");
    mkdirSync(unpacked, { recursive: true, mode: 0o755 });
    mkdirSync(join(resources, "legal"));
    for (const file of ["arc", "relay.txt"]) copyFileSync(join(out, "messages-assets", file), join(unpacked, file));
    const asar: typeof import("@electron/asar") = require("@electron/asar");
    const extract = vi.spyOn(asar, "extractFile").mockImplementation((archive, file) => {
      expect(archive).toEqual(join(resources, "app.asar"));
      return readFileSync(join(root, file));
    });
    const packed = () => onAfterPack.mock.calls[0][0]({ packager: { getResourcesDir: () => resources } });
    packed();
    expect(extract).toHaveBeenCalledTimes(5);
    if (reviewed) {
      const file = join(resources, "legal/ARC-LICENSES.txt");
      expect(readFileSync(file, "utf8")).toEqual(reviewed.text);
      const verify = () => require("../../../scripts/messages-pilot-builder.cjs").verify(root, root);
      const { DESKTOP_UPDATE_TARGETS } = require("../../../scripts/desktop-update-source.mjs");
      writeFileSync(join(resources, "desktop-update-source.json"), JSON.stringify({ schemaVersion: 2,
        kind: "test", signingPublicKey: null, feeds: Object.fromEntries(DESKTOP_UPDATE_TARGETS.map((t: string) => [t, null])) }));
      verify();
      writeFileSync(file, "different");
      expect(verify).toThrow("notices");
    }
    extract.mockReturnValueOnce(Buffer.from("different entry"));
    expect(packed).toThrow("differs");
    writeFileSync(join(unpacked, "relay.txt"), "changed");
    expect(packed).toThrow("Unexpected");
    writeFileSync(join(out, "messages-assets/arc"), "changed");
    expect(() => pilot.afterExtract(context)).toThrow("Unexpected");
    // The existing release gate must keep rejecting compiled pilot records even in a test shell.
    mkdirSync(join(resources, "app"), { recursive: true });
    symlinkSync(join(root, "out"), join(resources, "app/out"), "dir");
    expect(() => assertReleaseAppSwitches(resources)).toThrow(testCdp ? "CDP" : "throwaway");
  });
});
