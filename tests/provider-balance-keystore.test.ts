import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profile: "", available: vi.fn(), decrypt: vi.fn(), get: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => mocks.profile },
  safeStorage: { isEncryptionAvailable: mocks.available, decryptString: mocks.decrypt },
}));
vi.mock("../src/main/macosKeychain.js", () => ({ macosKeychain: { get: mocks.get } }));
import { getProviderKey, macosKeychainServiceForUserData } from "../src/main/keystore.js";

const encoded = (value: string): string => Buffer.from(value).toString("base64");
const writeStore = (value: Record<string, string>): void => {
  writeFileSync(join(mocks.profile, "provider-keys.json"), JSON.stringify(value));
};

describe("single-key balance credential lookup", () => {
  beforeEach(() => {
    mocks.profile = mkdtempSync(join(tmpdir(), "agenc-balance-keystore-"));
    mocks.available.mockReset().mockReturnValue(true);
    mocks.decrypt.mockReset().mockReturnValue("synthetic-deepseek-secret");
    mocks.get.mockReset();
  });
  afterEach(() => {
    rmSync(mocks.profile, { recursive: true, force: true });
  });

  it("does not contact secure storage on a fresh profile", () => {
    expect(getProviderKey("DEEPSEEK_API_KEY")).toBeUndefined();
    expect(mocks.available).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
  });
  it("does not contact storage when only unrelated slots exist", () => {
    writeStore({ XAI_API_KEY: encoded("unrelated-ciphertext"), MODEL_API_KEY: "macos-keychain:v1" });
    expect(getProviderKey("DEEPSEEK_API_KEY")).toBeUndefined();
    expect(mocks.available).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
  });
  it("decrypts only the requested ciphertext even when other rows cannot decrypt", () => {
    writeStore({ DEEPSEEK_API_KEY: encoded("chosen-ciphertext"), XAI_API_KEY: encoded("broken"), MODEL_API_KEY: "macos-keychain:v1" });
    expect(getProviderKey("DEEPSEEK_API_KEY")).toBe("synthetic-deepseek-secret");
    expect(mocks.decrypt).toHaveBeenCalledExactlyOnceWith(Buffer.from("chosen-ciphertext"));
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it.each(["__proto__", "DEEPSEEK_API_KEY\n", "../../key", "deepseek"])("rejects invalid slot names without accessing the OS: %s", (slot) => {
    expect(() => getProviderKey(slot)).toThrow("The provider key slot is invalid");
    expect(mocks.available).not.toHaveBeenCalled(); expect(mocks.get).not.toHaveBeenCalled();
  });
  it.each(["locked", "throw", "empty"])("reports a stored but unreadable safeStorage row: %s", (kind) => {
    writeStore({ DEEPSEEK_API_KEY: encoded("ciphertext") });
    if (kind === "locked") mocks.available.mockReturnValue(false);
    if (kind === "empty") mocks.decrypt.mockReturnValue("");
    if (kind === "throw") mocks.decrypt.mockImplementation(() => { throw Error("sensitive diagnostics"); });
    expect(() => getProviderKey("DEEPSEEK_API_KEY")).toThrow("The saved provider key could not be read from secure storage");
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("reads just the named profile-isolated macOS item", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    writeStore({ MOONSHOT_API_KEY: "macos-keychain:v1", XAI_API_KEY: "macos-keychain:v1" });
    mocks.get.mockReturnValue("synthetic-kimi-secret");
    expect(getProviderKey("MOONSHOT_API_KEY")).toBe("synthetic-kimi-secret");
    expect(mocks.get).toHaveBeenCalledExactlyOnceWith(macosKeychainServiceForUserData(mocks.profile), "MOONSHOT_API_KEY");
    expect(mocks.available).not.toHaveBeenCalled(); expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("does not reach macOS Keychain when the mock-keychain switch is present", () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    vi.spyOn(process, "argv", "get").mockReturnValue(["electron", "--use-mock-keychain"]);
    writeStore({ MOONSHOT_API_KEY: "macos-keychain:v1" });
    expect(() => getProviderKey("MOONSHOT_API_KEY")).toThrow("could not be read from secure storage");
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it.each([undefined, ""])("reports a saved marker whose OS item is missing: %s", (value) => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    writeStore({ MOONSHOT_API_KEY: "macos-keychain:v1" }); mocks.get.mockReturnValue(value);
    expect(() => getProviderKey("MOONSHOT_API_KEY")).toThrow("could not be read from secure storage");
  });
});
