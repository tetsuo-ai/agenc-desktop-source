import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  userDataPath: "",
  isEncryptionAvailable: vi.fn<() => boolean>(),
  encryptString: vi.fn<(value: string) => Buffer>(),
  decryptString: vi.fn<(value: Buffer) => string>(),
}));
const keychain = vi.hoisted(() => ({
  get: vi.fn<(service: string, account: string) => string | undefined>(),
  set: vi.fn<(service: string, account: string, secret: string) => void>(),
  delete: vi.fn<(service: string, account: string) => void>(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => electron.userDataPath },
  safeStorage: {
    isEncryptionAvailable: electron.isEncryptionAvailable,
    encryptString: electron.encryptString,
    decryptString: electron.decryptString,
  },
}));
vi.mock("./macosKeychain.js", () => ({ macosKeychain: keychain }));

import {
  deleteProviderKey,
  decryptProviderKeys,
  listProviderKeys,
  macosKeychainFallbackAllowed,
  macosKeychainServiceForUserData,
  setProviderKey,
} from "./keystore.js";

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function freshUserData(): string {
  const root = mkdtempSync(join(tmpdir(), "agenc-keystore-test-"));
  roots.push(root);
  electron.userDataPath = root;
  return root;
}

describe("decryptProviderKeys", () => {
  it("does not contact the OS keychain for an empty first-run profile", () => {
    freshUserData();
    electron.isEncryptionAvailable.mockImplementation(() => {
      throw new Error("keychain must not be contacted");
    });

    expect(decryptProviderKeys()).toEqual({});
    expect(electron.isEncryptionAvailable).not.toHaveBeenCalled();
  });

  it("decrypts persisted rows only after encryption is available", () => {
    const root = freshUserData();
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "provider-keys.json"),
      JSON.stringify({ XAI_API_KEY: Buffer.from("ciphertext").toString("base64") }),
    );
    electron.isEncryptionAvailable.mockReturnValue(true);
    electron.decryptString.mockReturnValue("secret");

    expect(decryptProviderKeys()).toEqual({ XAI_API_KEY: "secret" });
    expect(electron.isEncryptionAvailable).toHaveBeenCalledOnce();
    expect(electron.decryptString).toHaveBeenCalledOnce();
  });

  it("stores Pay-As-You-Go and Token Plan keys in independent slots", () => {
    const root = freshUserData();
    electron.isEncryptionAvailable.mockReturnValue(true);
    electron.encryptString.mockImplementation((value) =>
      Buffer.from(`encrypted:${value}`),
    );

    setProviderKey("DASHSCOPE_API_KEY", "payg-secret");
    setProviderKey("QWEN_TOKEN_PLAN_API_KEY", "plan-secret");

    expect(listProviderKeys()).toEqual([
      "DASHSCOPE_API_KEY",
      "QWEN_TOKEN_PLAN_API_KEY",
    ]);
    const stored = JSON.parse(
      readFileSync(join(root, "provider-keys.json"), "utf8"),
    ) as Record<string, string>;
    expect(Buffer.from(stored.DASHSCOPE_API_KEY!, "base64").toString()).toBe(
      "encrypted:payg-secret",
    );
    expect(
      Buffer.from(stored.QWEN_TOKEN_PLAN_API_KEY!, "base64").toString(),
    ).toBe("encrypted:plan-secret");
  });

  it("falls back to a profile-isolated macOS Keychain item without plaintext", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const root = freshUserData();
    electron.isEncryptionAvailable.mockReturnValue(false);
    keychain.get.mockReturnValueOnce(undefined);
    const epoch = () => readFileSync(join(root, "provider-keys.json.epoch"), "utf8");
    keychain.set.mockImplementationOnce(() => { expect(epoch()).toBe("changing"); });

    setProviderKey("DASHSCOPE_API_KEY", "fallback-secret");
    const generation = epoch();
    expect(generation).toMatch(/^[0-9a-f-]{36}$/);

    const service = macosKeychainServiceForUserData(root);
    expect(keychain.set).toHaveBeenCalledWith(
      service,
      "DASHSCOPE_API_KEY",
      "fallback-secret",
    );
    const persisted = readFileSync(
      join(root, "provider-keys.json"),
      "utf8",
    );
    expect(persisted).not.toContain("fallback-secret");
    expect(JSON.parse(persisted)).toEqual({
      DASHSCOPE_API_KEY: "macos-keychain:v1",
    });
    expect(listProviderKeys()).toEqual(["DASHSCOPE_API_KEY"]);

    keychain.get.mockReturnValue("fallback-secret");
    expect(decryptProviderKeys()).toEqual({
      DASHSCOPE_API_KEY: "fallback-secret",
    });

    keychain.delete.mockImplementationOnce(() => { expect(epoch()).toBe("changing"); });
    deleteProviderKey("DASHSCOPE_API_KEY");
    expect(epoch()).not.toBe(generation);
    expect(keychain.delete).toHaveBeenCalledWith(
      service,
      "DASHSCOPE_API_KEY",
    );
    expect(listProviderKeys()).toEqual([]);
  });

  it("refuses a Linux key save when secure storage is unavailable", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    const root = freshUserData();
    electron.isEncryptionAvailable.mockReturnValue(false);

    expect(() => setProviderKey("MODEL_API_KEY", "synthetic-meta-secret")).toThrow(
      "Secure OS key storage is unavailable. The key cannot be stored safely.",
    );
    expect(electron.encryptString).not.toHaveBeenCalled();
    expect(keychain.get).not.toHaveBeenCalled();
    expect(keychain.set).not.toHaveBeenCalled();
    expect(readFileSync.bind(null, join(root, "provider-keys.json"))).toThrow();
  });

  it("rolls back a Keychain write when its marker cannot commit", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const root = freshUserData();
    // A directory at the destination makes the final atomic rename fail.
    mkdirSync(join(root, "provider-keys.json"));
    electron.isEncryptionAvailable.mockReturnValue(false);
    keychain.get.mockReturnValue(undefined);

    expect(() => setProviderKey("MODEL_API_KEY", "rollback-secret")).toThrow(
      "Secure provider-key metadata could not be saved",
    );
    expect(keychain.delete).toHaveBeenCalledWith(
      macosKeychainServiceForUserData(root),
      "MODEL_API_KEY",
    );
  });

  it("does not reach the real Keychain when the mock switch is active", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const root = freshUserData();
    electron.isEncryptionAvailable.mockReturnValue(false);
    const originalArgv = process.argv;
    process.argv = [...originalArgv, "--use-mock-keychain"];
    try {
      expect(() => setProviderKey("MODEL_API_KEY", "mock-secret")).toThrow(
        "Secure OS key storage is unavailable",
      );
    } finally {
      process.argv = originalArgv;
    }
    expect(keychain.get).not.toHaveBeenCalled();
    expect(keychain.set).not.toHaveBeenCalled();
    expect(readFileSync.bind(null, join(root, "provider-keys.json"))).toThrow();
  });

  it("fails closed instead of migrating a Keychain marker in mock mode", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const root = freshUserData();
    writeFileSync(
      join(root, "provider-keys.json"),
      JSON.stringify({ MODEL_API_KEY: "macos-keychain:v1" }),
    );
    electron.isEncryptionAvailable.mockReturnValue(true);
    const originalArgv = process.argv;
    process.argv = [...originalArgv, "--use-mock-keychain"];
    try {
      expect(() => setProviderKey("MODEL_API_KEY", "replacement-secret")).toThrow(
        "Secure OS key storage is unavailable",
      );
      expect(() => deleteProviderKey("MODEL_API_KEY")).toThrow(
        "The key cannot be deleted safely.",
      );
    } finally {
      process.argv = originalArgv;
    }
    expect(electron.encryptString).not.toHaveBeenCalled();
    expect(keychain.get).not.toHaveBeenCalled();
    expect(keychain.set).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(join(root, "provider-keys.json"), "utf8"))).toEqual(
      { MODEL_API_KEY: "macos-keychain:v1" },
    );
  });

  it("decrypts and deletes mixed safeStorage and Keychain rows independently", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    freshUserData();
    electron.isEncryptionAvailable.mockReturnValue(true);
    electron.encryptString.mockImplementation((value) =>
      Buffer.from(`encrypted:${value}`),
    );
    electron.decryptString.mockImplementation((value) =>
      value.toString().replace(/^encrypted:/, ""),
    );

    setProviderKey("DASHSCOPE_API_KEY", "payg-secret");
    electron.isEncryptionAvailable.mockReturnValue(false);
    keychain.get.mockReturnValueOnce(undefined);
    setProviderKey("QWEN_TOKEN_PLAN_API_KEY", "plan-secret");

    electron.isEncryptionAvailable.mockReturnValue(true);
    keychain.get.mockReturnValue("plan-secret");
    expect(decryptProviderKeys()).toEqual({
      DASHSCOPE_API_KEY: "payg-secret",
      QWEN_TOKEN_PLAN_API_KEY: "plan-secret",
    });

    keychain.delete.mockClear();
    deleteProviderKey("DASHSCOPE_API_KEY");
    expect(keychain.delete).not.toHaveBeenCalled();
    deleteProviderKey("QWEN_TOKEN_PLAN_API_KEY");
    expect(keychain.delete).toHaveBeenCalledOnce();
    expect(listProviderKeys()).toEqual([]);
  });

  it("never uses the real Keychain fallback for a mock-keychain run", () => {
    expect(
      macosKeychainFallbackAllowed("darwin", ["AgenC", "--use-mock-keychain"]),
    ).toBe(false);
    expect(
      macosKeychainFallbackAllowed("darwin", [
        "AgenC",
        "--use-mock-keychain=true",
      ]),
    ).toBe(false);
    expect(macosKeychainFallbackAllowed("darwin", ["AgenC"])).toBe(true);
    expect(macosKeychainFallbackAllowed("linux", ["AgenC"])).toBe(false);
  });

  it("uses distinct opaque services for distinct user-data profiles", () => {
    const first = macosKeychainServiceForUserData("/tmp/agenc-profile-a");
    const second = macosKeychainServiceForUserData("/tmp/agenc-profile-b");
    expect(first).not.toBe(second);
    expect(first).toMatch(/^ai\.tetsuo\.agenc\.desktop\.provider-keys\.[a-f0-9]{32}$/);
    expect(first).not.toContain("agenc-profile-a");
  });
});
