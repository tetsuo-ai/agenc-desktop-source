import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";

interface Page {
  totalBytes: number;
  base64: string;
}

/** Both the buyer's confirmed delivery and the worker's held result use
 * bounded wallet reads. Validate part identity in the authenticated reader. */
export async function readDeliveryPart<T extends Page>(
  read: (offset: number) => Promise<T>,
  limit: number,
) {
  let offset = 0;
  let data: Uint8Array<ArrayBuffer> | undefined;
  let page: T;
  do {
    page = await read(offset);
    if (
      !Number.isSafeInteger(page.totalBytes) ||
      page.totalBytes < 0 ||
      page.totalBytes > limit ||
      (data && data.length !== page.totalBytes)
    )
      throw new Error("The delivery size changed. Open it again.");
    data ??= new Uint8Array(page.totalBytes);
    const bytes = Uint8Array.from(atob(page.base64), (c) => c.charCodeAt(0));
    if (
      bytes.length > data.length - offset ||
      (!bytes.length && offset < data.length)
    )
      throw new Error("The delivery could not be read completely.");
    data.set(bytes, offset);
    offset += bytes.length;
    if ("next" in page && page.next !== (offset < data.length ? offset : null))
      throw new Error("The delivery offset changed. Open it again.");
  } while (offset < data.length);
  return { data, page };
}

export async function verifyFileBytes(
  bytes: Uint8Array<ArrayBuffer>,
  file: Pick<DeliveryFile, "bytes" | "sha256">,
) {
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  if (bytes.length !== file.bytes || hash !== file.sha256)
    throw new Error("The file changed. Open the delivery again.");
}
