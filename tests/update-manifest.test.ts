import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import {
  UPDATE_TARGETS,
  channelFileName,
  compareVersions,
  decodeBase64Exact,
  manifestRejectsUpdateInfo,
  parseUpdateManifest,
  validateChannelArtifacts,
  verifyManifestSignature,
} from "../src/main/updateManifest.js";
import { generateSigningKey, signManifest, manifestSigningMessage } from "../scripts/desktop-update-signing.mjs";
import { macosChannelManifest } from "../scripts/write-macos-update-channel.mjs";

const key = generateKeyPairSync("ed25519");
const rawPublic = new Uint8Array(key.publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const digest = Buffer.alloc(64, 7).toString("base64");
const otherDigest = Buffer.alloc(64, 9).toString("base64");
const manifestText = [
  "version: 0.1.1",
  "files:",
  "  - url: AgenC-0.1.1-mac-arm64.zip",
  `    sha512: ${digest}`,
  "    size: 123456",
  "    blockMapSize: 999",
  "path: AgenC-0.1.1-mac-arm64.zip",
  `sha512: ${digest}`,
  "releaseDate: '2026-09-18T20:00:00.000Z'",
  "",
].join("\n");
const signed = (text: string): Uint8Array => new Uint8Array(sign(null, manifestSigningMessage("latest-arm64-mac.yml", Buffer.from(text)), key.privateKey));

describe("update channel files", () => {
  it("names one channel file per target the way electron-updater expects", () => {
    expect(channelFileName("darwin-arm64", "latest-arm64")).toBe("latest-arm64-mac.yml");
    expect(channelFileName("darwin-x64", "latest-x64")).toBe("latest-x64-mac.yml");
    expect(channelFileName("linux-x64", "latest")).toBe("latest-linux.yml");
    // The .deb reads its own file next to the AppImage's.
    expect(channelFileName("linux-x64-deb", "latest-deb")).toBe("latest-deb-linux.yml");
    expect(channelFileName("win32-x64", "latest")).toBe("latest.yml");
    expect(UPDATE_TARGETS).toEqual(["darwin-arm64", "darwin-x64", "linux-x64", "linux-x64-deb", "win32-x64"]);
    for (const channel of ["", "Latest", "latest_1", "a".repeat(33), "../x", "latest mac"]) {
      expect(() => channelFileName("win32-x64", channel)).toThrow();
    }
  });

  it("accepts only canonical base64 of the exact length", () => {
    expect(decodeBase64Exact(`${digest}\n`, 64)).toHaveLength(64);
    expect(() => decodeBase64Exact(digest, 32)).toThrow();
    expect(() => decodeBase64Exact(digest.slice(0, -1), 64)).toThrow();
    expect(() => decodeBase64Exact(`${digest}!`, 64)).toThrow();
  });
});

describe("manifest signatures", () => {
  it("verifies a detached Ed25519 signature over the exact bytes", () => {
    const bytes = Buffer.from(manifestText);
    expect(verifyManifestSignature("latest-arm64-mac.yml", bytes, signed(manifestText), rawPublic)).toBe(true);
    expect(verifyManifestSignature("latest-arm64-mac.yml", Buffer.from(`${manifestText} `), signed(manifestText), rawPublic)).toBe(false);
    expect(verifyManifestSignature("latest-arm64-mac.yml", bytes, signed(manifestText).subarray(1), rawPublic)).toBe(false);
    const other = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    expect(verifyManifestSignature("latest-arm64-mac.yml", bytes, signed(manifestText), new Uint8Array(other))).toBe(false);
    expect(verifyManifestSignature("latest-arm64-mac.yml", bytes, signed(manifestText), rawPublic.subarray(1))).toBe(false);
    expect(verifyManifestSignature("latest-arm64-mac.yml", new Uint8Array(0), signed(""), rawPublic)).toBe(false);
  });

  it("accepts what the release signing script produces", () => {
    const { privateKeyPem, publicKeyBase64 } = generateSigningKey();
    const signature = decodeBase64Exact(signManifest("latest-arm64-mac.yml", Buffer.from(manifestText), privateKeyPem), 64);
    expect(verifyManifestSignature("latest-arm64-mac.yml", Buffer.from(manifestText), signature, decodeBase64Exact(publicKeyBase64, 32))).toBe(true);
  });
});

describe("manifest parsing", () => {
  it("reads the electron-builder channel file strictly", () => {
    expect(parseUpdateManifest(manifestText)).toEqual({
      version: "0.1.1",
      files: [{ url: "AgenC-0.1.1-mac-arm64.zip", sha512: digest, size: 123456 }],
      releaseDate: "2026-09-18T20:00:00.000Z",
      releaseNotes: null,
    });
    const notes = parseUpdateManifest(`${manifestText}releaseNotes:\n  - version: 0.1.1\n    note: Fixes\n`);
    expect(notes.releaseNotes).toBe("0.1.1\nFixes");
    expect(parseUpdateManifest(`${manifestText}releaseNotes: 'Plain text'\n`).releaseNotes).toBe("Plain text");
  });

  it("keeps artifacts on their platform and architecture", () => {
    const file = (url: string) => ({ version: "0.1.1", files: [{ url, sha512: digest, size: 10 }], releaseDate: null, releaseNotes: null });
    expect(() => validateChannelArtifacts(file("AgenC-0.1.1-linux-x86_64.AppImage"), "linux-x64")).not.toThrow();
    expect(() => validateChannelArtifacts(file("AgenC-0.1.1-linux-amd64.deb"), "linux-x64-deb")).not.toThrow();
    expect(() => validateChannelArtifacts(file("AgenC-0.1.1-win-x64.exe"), "win32-x64")).not.toThrow();
    expect(() => validateChannelArtifacts(file("AgenC-0.1.1-arm64.dmg"), "darwin-arm64")).not.toThrow();
    expect(() => validateChannelArtifacts(file("AgenC-0.1.1-mac-x64.zip"), "darwin-x64")).not.toThrow();
    // An AppImage channel never offers the deb (released AppImages refuse it), and the reverse.
    for (const [url, target] of [["AgenC-0.1.1-win-x64.exe", "linux-x64"], ["AgenC-0.1.1-linux-x64.AppImage", "win32-x64"],
      ["AgenC-0.1.1-x64.dmg", "darwin-arm64"], ["AgenC-0.1.1-win-x64.exe", "darwin-x64"],
      ["AgenC-0.1.1-linux-amd64.deb", "linux-x64"], ["AgenC-0.1.1-linux-x86_64.AppImage", "linux-x64-deb"],
      ["AgenC-0.1.1-linux-amd64.rpm", "linux-x64-deb"]] as const) {
      expect(() => validateChannelArtifacts(file(url), target)).toThrow(/does not belong/);
    }
  });

  it.each([
    ["a version that is not three numbers", manifestText.replace("version: 0.1.1", "version: 1.0")],
    ["a file name with a path", manifestText.replaceAll("AgenC-0.1.1-mac-arm64.zip", "../AgenC.zip")],
    ["a file name with a scheme", manifestText.replaceAll("AgenC-0.1.1-mac-arm64.zip", "https://evil.example/x.zip")],
    ["a digest of the wrong length", manifestText.replaceAll(digest, digest.slice(0, -4))],
    ["a legacy path that is not in the list", manifestText.replace("path: AgenC-0.1.1-mac-arm64.zip", "path: other.zip")],
    ["a legacy digest that is not in the list", manifestText.replace(`sha512: ${digest}\nreleaseDate`, `sha512: ${otherDigest}\nreleaseDate`)],
    ["a zero size", manifestText.replace("size: 123456", "size: 0")],
    ["a release date that is not a date", manifestText.replace("'2026-09-18T20:00:00.000Z'", "'yesterday'")],
    ["no files", "version: 0.1.1\nfiles: []\n"],
    ["a list instead of a mapping", "- version: 0.1.1\n"],
    ["an oversized document", `${manifestText}${"# ".repeat(40_000)}\n`],
  ])("rejects %s", (_label, text) => {
    expect(() => parseUpdateManifest(text)).toThrow();
  });
});

describe("macOS download-page channel files", () => {
  it("are read by the app exactly as the release script writes them", () => {
    const text = macosChannelManifest({ version: "0.1.5", file: "AgenC-0.1.5-arm64.dmg", sha512: digest, size: 347070024,
      releaseDate: "2026-09-23T12:00:00.000Z" });
    expect(parseUpdateManifest(text)).toEqual({
      version: "0.1.5", files: [{ url: "AgenC-0.1.5-arm64.dmg", sha512: digest, size: 347070024 }],
      releaseDate: "2026-09-23T12:00:00.000Z", releaseNotes: null,
    });
  });
});

describe("offer acceptance", () => {
  const manifest = parseUpdateManifest(manifestText);
  const offered = { version: "0.1.1", files: [{ url: "AgenC-0.1.1-mac-arm64.zip", sha512: digest, size: 123456 }] };

  it("orders versions numerically with prereleases before their release", () => {
    expect(compareVersions("0.1.1", "0.1.0")).toBe(1);
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
    expect(compareVersions("0.2.0-beta.1", "0.2.0")).toBe(-1);
    expect(compareVersions("0.2.0-beta.2", "0.2.0-beta.1")).toBe(1);
    expect(compareVersions("0.1.1", "0.1.1")).toBe(0);
    expect(() => compareVersions("0.1", "0.1.1")).toThrow();
  });

  it("orders prerelease identifiers by SemVer precedence, numbers numerically", () => {
    // electron-updater decides "newer" with the semver package; a different
    // order here would refuse a real update or skip verification of one.
    expect(compareVersions("0.1.5-test.10", "0.1.5-test.2")).toBe(1);
    expect(compareVersions("0.1.5-test.2", "0.1.5-test.10")).toBe(-1);
    const precedence = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2",
      "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
    for (let index = 1; index < precedence.length; index += 1) {
      expect(compareVersions(precedence[index], precedence[index - 1])).toBe(1);
      expect(compareVersions(precedence[index - 1], precedence[index])).toBe(-1);
    }
    expect(compareVersions("1.0.0-rc.99999999999999999999", "1.0.0-rc.99999999999999999998")).toBe(1);
    expect(compareVersions("1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
  });

  it("agrees with the semver package electron-updater uses to decide what is newer", () => {
    const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve("electron-updater"));
    const semver = requireFromUpdater("semver") as { compare: (a: string, b: string) => number };
    const versions = ["0.1.4", "0.1.5-test.1", "0.1.5-test.2", "0.1.5-test.10", "0.1.5-rc.1", "0.1.5", "0.1.10",
      "0.2.0-beta", "0.2.0-beta.1", "0.2.0-beta.a", "0.2.0", "1.0.0-0", "1.0.0-alpha-1", "1.0.0"];
    for (const a of versions) {
      for (const b of versions) expect(`${a} ${b} ${compareVersions(a, b)}`).toBe(`${a} ${b} ${semver.compare(a, b)}`);
    }
  });

  it("accepts only the exact release the signed manifest describes", () => {
    expect(manifestRejectsUpdateInfo(manifest, offered, "0.1.0")).toBeNull();
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [{ url: offered.files[0].url, sha512: digest }] }, "0.1.0")).toBeNull();
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, version: "0.1.2" }, "0.1.0")).toMatch(/version differs/);
    expect(manifestRejectsUpdateInfo(manifest, offered, "0.1.1")).toMatch(/newer version/);
    expect(manifestRejectsUpdateInfo(manifest, offered, "0.2.0")).toMatch(/newer version/);
    expect(manifestRejectsUpdateInfo(manifest, offered, "garbage")).toMatch(/newer version/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [] }, "0.1.0")).toMatch(/file list differs/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [...offered.files, offered.files[0]] }, "0.1.0")).toMatch(/file list differs/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [{ ...offered.files[0], sha512: otherDigest }] }, "0.1.0")).toMatch(/not in the signed manifest/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [{ ...offered.files[0], url: "AgenC.zip" }] }, "0.1.0")).toMatch(/not in the signed manifest/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [{ ...offered.files[0], size: 1 }] }, "0.1.0")).toMatch(/size differs/);
    expect(manifestRejectsUpdateInfo(manifest, { ...offered, files: [null] }, "0.1.0")).toMatch(/malformed/);
  });
});
