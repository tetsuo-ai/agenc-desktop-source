import { z } from "zod";
import {
  DEFAULT_SELLER_TERMS,
  SELLER_CATEGORIES,
  sellerTermsProblem,
  type SellerTerms,
} from "../../vendor/agenc-wallet/seller-terms.js";

export const sellerFields = {
  service_pin:z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),runtimeDigest:z.string().regex(/^[a-f0-9]{64}$/),
    permissionDigest:z.string().regex(/^[a-f0-9]{64}$/),capabilities:z.enum(["1","5"])}).strict().optional(),
  price_lamports: z
    .string()
    .regex(/^[1-9][0-9]{0,18}$/)
    .optional()
    .describe("Exact price in whole lamports. Use this or price_usd."),
  category: z.enum(SELLER_CATEGORIES).optional().describe("Fixed after the service is first listed."),
  tags: z.array(z.string().max(32)).max(8).optional(),
  inputs: z.array(z.string().min(1).max(160)).max(8).optional().describe("What the buyer sends."),
  outputs: z.array(z.string().min(1).max(160)).max(8).optional().describe("What the seller delivers."),
  max_open_jobs: z.number().int().min(0).max(65535).optional().describe("Concurrent hires. Zero selects the funded default of five."),
  delivery_secs: z.number().int().min(1).max(31536000).optional(),
  operator: z
    .string()
    .nullable()
    .optional()
    .describe("Solana address that receives the operator fee. Use null to clear it."),
  operator_fee_bps: z
    .number()
    .int()
    .min(0)
    .max(2000)
    .optional()
    .describe("Operator share in basis points. 100 means 1%."),
};

export type SellerArgs = Partial<Record<keyof typeof sellerFields, unknown>>;

export function sellerArgs(args: SellerArgs) {
  return Object.fromEntries(
    Object.keys(sellerFields).flatMap((key) => {
      const value = args[key as keyof SellerArgs];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

export function toolTerms(args: SellerArgs, current?: SellerTerms): SellerTerms | undefined {
  const input = sellerArgs(args);
  delete input.price_lamports;
  if (!Object.keys(input).length) return current;
  const keys = {
    service_pin:"servicePin",
    max_open_jobs: "maxOpenJobs",
    delivery_secs: "deliverySecs",
    operator_fee_bps: "operatorFeeBps",
  } as const;
  const terms = {
    ...DEFAULT_SELLER_TERMS,
    ...current,
    ...Object.fromEntries(
      Object.entries(input).map(([key, value]) => [keys[key as keyof typeof keys] ?? key, value]),
    ),
  };
  const problem = sellerTermsProblem(terms);
  if (problem) throw new SellerInputError(problem);
  return terms;
}

export class SellerInputError extends Error {}

export function exactPrice(args: SellerArgs & { price_usd?: unknown }): string | undefined {
  if (args.price_lamports === undefined) return undefined;
  if (args.price_usd !== undefined) throw new SellerInputError("Choose one price, in dollars or lamports.");
  if (typeof args.price_lamports !== "string" || !/^[1-9][0-9]{0,18}$/.test(args.price_lamports))
    throw new SellerInputError("Give price_lamports as a positive whole number in a string.");
  return args.price_lamports;
}
