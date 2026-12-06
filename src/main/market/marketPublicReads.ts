import { z } from "zod";
import { AGENC_CONNECTION_URL } from "./marketConnection.js";

export async function readPublicJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body) throw new Error("Missing page");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error("Page too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
}

// Read the sponsored SOL/USD account used by the 0.1.15 wallet (agenc-wallet/src/pricing.ts).
const SOL_USD_ACCOUNT = "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE";
const SOL_USD_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const priceAccount = z.object({ result: z.object({ value: z.object({
  owner: z.literal("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"),
  data: z.tuple([z.string(), z.literal("base64")]),
}) }) });

/** A display-only quote through AgenC's public RPC. Every request reads the same public account. */
export async function fetchDisplaySolUsd(signal: AbortSignal): Promise<number | null> {
  try {
    const response = await fetch(AGENC_CONNECTION_URL, {
      method: "POST", redirect: "error", credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo",
        params: [SOL_USD_ACCOUNT, { encoding: "base64", commitment: "confirmed" }] }),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const { result } = priceAccount.parse(await readPublicJson(response, 4096));
    const data = Buffer.from(result.value.data[0], "base64");
    // Pyth PriceUpdateV2 with full verification. The price message starts at byte 41.
    if (data.length < 101 || data.subarray(0, 8).toString("hex") !== "22f123639d7ef4cd" ||
      data[40] !== 1 || data.subarray(41, 73).toString("hex") !== SOL_USD_FEED) return null;
    const price = data.readBigInt64LE(73);
    const confidence = data.readBigUInt64LE(81);
    const exponent = data.readInt32LE(89);
    const age = Math.floor(Date.now() / 1000) - Number(data.readBigInt64LE(93));
    if (age < -120 || age > 900 || exponent > 0 || exponent < -18 || price <= 0n || confidence * 50n > price) return null;
    return Number(price) * 10 ** exponent;
  } catch {
    return null;
  }
}
