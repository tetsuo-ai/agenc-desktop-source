interface PurchaseInput {
  directory: string;
  scope: { installation: string; project: string; network: string; payer: string };
  method: string;
  terms: Record<string, unknown>;
  operationId?: unknown;
  /**
   * For a service change sent with no operation ID: whether the operation this
   * ID names is over with nothing sent and no money moved, by the caller's own
   * record. Only then does the same change, asked again, get a new ID.
   */
  ended?(id: string): boolean;
}

export function purchaseIntent(input: PurchaseInput): string;
export function forwardPurchaseIntent<T>(input: PurchaseInput & {
  lookup(id: string): Promise<T | null>;
  dispatch(id: string): Promise<T>;
}): Promise<{ operationId: string; outcome: T }>;
interface SellerBinding { operationId: string; network: string; seller: string; quoteId: string }
export function bindSellerQuote(input: PurchaseInput, seller: string, quoteId: string): SellerBinding;
export function sellerQuoteBinding(input: PurchaseInput): SellerBinding | null;
