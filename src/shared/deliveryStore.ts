/**
 * Where the AgenC marketplace keeps deliveries and review notes: one place, read by the wallet host (marketBoot.ts)
 * and by the dispute tools, so a store that moves is changed here only.
 */
export interface DeliveryStoreConfig {
  /** The public store: `${artifactBaseUrl}/artifacts/<sha256>` serves a delivery or a note. */
  readonly artifactBaseUrl: string;
  /** agenc.ag's signed upload route. */
  readonly artifactUploadUrl: string;
}

export const MARKET_DELIVERY_STORE: DeliveryStoreConfig = {
  artifactBaseUrl: "https://hppmdbethfb8gze5.public.blob.vercel-storage.com",
  artifactUploadUrl: "https://agenc.ag/api/artifacts",
};
