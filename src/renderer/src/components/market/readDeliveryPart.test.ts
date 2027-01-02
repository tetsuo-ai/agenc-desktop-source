import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyFileBytes } from "./readDeliveryPart.js";

/**
 * Offline regression tests for verifyFileBytes (AgenC task
 * A4QBwcnhXFm5R1SPzwPDygcfnnKSdkPiuienTBsYNDRc).
 *
 * The expected hashes below are the published SHA-256 test vectors for
 * "abc" and the empty string, cross-checked against node:crypto. The
 * function under test digests with the real local digest function
 * (crypto.subtle.digest) — nothing is mocked.
 */
const ABC = new Uint8Array([0x61, 0x62, 0x63]); // "abc"
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const CHANGED = "The file changed. Open the delivery again.";

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

describe("verifyFileBytes", () => {
  it("accepts a known small byte fixture whose length and SHA-256 both match", async () => {
    expect(sha256(ABC)).toBe(ABC_SHA256);
    await expect(verifyFileBytes(ABC, { bytes: 3, sha256: ABC_SHA256 })).resolves.toBeUndefined();
  });

  it("accepts an empty file whose recorded hash is the empty SHA-256", async () => {
    const empty = new Uint8Array(0);
    expect(sha256(empty)).toBe(EMPTY_SHA256);
    await expect(verifyFileBytes(empty, { bytes: 0, sha256: EMPTY_SHA256 })).resolves.toBeUndefined();
  });

  it("rejects when the expected length is wrong even though the hash matches", async () => {
    await expect(verifyFileBytes(ABC, { bytes: 4, sha256: ABC_SHA256 })).rejects.toThrow(CHANGED);
    await expect(verifyFileBytes(ABC, { bytes: 2, sha256: ABC_SHA256 })).rejects.toThrow(CHANGED);
  });

  it("rejects changed content of equal length (same byte count, different digest)", async () => {
    const tampered = new Uint8Array([0x61, 0x62, 0x64]); // "abd": same length as "abc"
    expect(tampered.length).toBe(ABC.length);
    expect(sha256(tampered)).not.toBe(ABC_SHA256);
    await expect(verifyFileBytes(tampered, { bytes: 3, sha256: ABC_SHA256 })).rejects.toThrow(CHANGED);
  });

  it("rejects an empty byte string against a non-empty file record", async () => {
    await expect(verifyFileBytes(new Uint8Array(0), { bytes: 3, sha256: ABC_SHA256 })).rejects.toThrow(CHANGED);
  });
});
