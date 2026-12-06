import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadOrCreateUnlockSecret,
  MarketSecretsError,
  marketSecretExists,
  type KeychainLike,
  type SecretSealer,
} from "./marketSecrets.js";

/** A stand-in for the OS keychain: reversible only by this object. */
function sealer(available = true): SecretSealer {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(value, "utf8").reverse(),
    decryptString: (value) => Buffer.from(value).reverse().toString("utf8"),
  };
}

const profile = (): string => mkdtempSync(join(tmpdir(), "agenc-market-secret-"));

describe("the wallet's unlock secret", () => {
  it("is created once, sealed, and read back the same", () => {
    const userDataPath = profile();
    expect(marketSecretExists(userDataPath)).toBe(false);
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    expect(first).toHaveLength(32);
    expect(marketSecretExists(userDataPath)).toBe(true);
    const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    expect(again.equals(first)).toBe(true);

    const file = join(userDataPath, "wallet", "unlock.json");
    const onDisk = readFileSync(file, "utf8");
    expect(onDisk).not.toContain(first.toString("base64"));
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses to create a wallet where nothing can keep a secret", () => {
    expect(() => loadOrCreateUnlockSecret({ userDataPath: profile(), sealer: sealer(false) })).toThrowError(
      MarketSecretsError,
    );
  });

  it("never replaces a secret it cannot read, which would orphan the wallet", () => {
    const userDataPath = profile();
    loadOrCreateUnlockSecret({ userDataPath, sealer: sealer() });
    const before = readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8");
    expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false) })).toThrowError(
      /could not be read/,
    );
    expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).toBe(before);
  });

  it("falls back to the login keychain where that is allowed", () => {
    const userDataPath = profile();
    const items = new Map<string, string>();
    const keychain: KeychainLike = {
      get: (service, account) => items.get(`${service}/${account}`),
      set: (service, account, secret) => void items.set(`${service}/${account}`, secret),
    };
    const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect(items.size).toBe(1);
    expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).toContain("macos-keychain:v1");
    const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain });
    expect(again.equals(first)).toBe(true);
  });

  describe("on Linux, where Electron may offer no real storage", () => {
    function keyring(): { keychain: KeychainLike; items: Map<string, string> } {
      const items = new Map<string, string>();
      return {
        items,
        keychain: {
          get: (service, account) => items.get(`${service}/${account}`),
          set: (service, account, secret) => void items.set(`${service}/${account}`, secret),
        },
      };
    }

    it("keeps the secret in the desktop keyring and says so beside the wallet", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      expect(first).toHaveLength(32);
      expect([...items.values()]).toEqual([first.toString("base64")]);
      const onDisk = readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8");
      expect(JSON.parse(onDisk)).toEqual({ sealed: "linux-keyring:v1" });
      expect(onDisk).not.toContain(first.toString("base64"));
    });

    it("reads a keyring-held secret back even on a run where the sealer works", () => {
      const userDataPath = profile();
      const { keychain } = keyring();
      const first = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      const again = loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring" });
      expect(again.equals(first)).toBe(true);
    });

    it("prefers the sealer for a new wallet when it can protect the secret", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true), keychain, keychainKind: "linux-keyring" });
      expect(items.size).toBe(0);
      expect(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8")).not.toContain("linux-keyring:v1");
    });

    it("never replaces a keyring-held secret it cannot reach today", () => {
      const userDataPath = profile();
      const { keychain, items } = keyring();
      loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain, keychainKind: "linux-keyring" });
      const before = [...items.values()];
      // No keyring on this run (no session bus, or the tool was removed).
      expect(() => loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(true) })).toThrowError(/Unlock your keyring/);
      // The keyring is there but the item is gone.
      const empty = keyring();
      expect(() =>
        loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain: empty.keychain, keychainKind: "linux-keyring" }),
      ).toThrowError(/could not be read/);
      expect(empty.items.size).toBe(0);
      expect([...items.values()]).toEqual(before);
      expect(JSON.parse(readFileSync(join(userDataPath, "wallet", "unlock.json"), "utf8"))).toEqual({ sealed: "linux-keyring:v1" });
    });

    it("refuses to create a wallet when the keyring will not take the secret", () => {
      const failing: KeychainLike = {
        get: () => undefined,
        set: () => {
          throw new Error("The keyring could not store the secret safely");
        },
      };
      const userDataPath = profile();
      expect(() =>
        loadOrCreateUnlockSecret({ userDataPath, sealer: sealer(false), keychain: failing, keychainKind: "linux-keyring" }),
      ).toThrowError(/no secure storage/);
      expect(marketSecretExists(userDataPath)).toBe(false);
    });
  });
});
