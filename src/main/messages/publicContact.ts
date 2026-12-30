import type { PublicContact } from "../../vendor/agenc-wallet/protocol.js";
import { contactText, parseContact } from "../../vendor/agenc-wallet/public-contact.js";
import { isReservedName } from "./reserved.js";

export type { PublicContact };

// Share the wallet's exact wire format. Desktop also excludes reserved names.
export function readPublicContact(entry: unknown): PublicContact | null {
  const contact = typeof entry === "string" ? parseContact(entry) : null;
  return contact && !isReservedName(contact.name) ? contact : null;
}

export function publicContactEntry(contact: PublicContact): string {
  const entry = contactText(contact);
  if (!entry || !readPublicContact(entry)) throw new Error("This Messages name cannot be published.");
  return entry;
}

// Reparse structured replies as well. Drop any unrelated fields.
export function publicContact(value: PublicContact | null): PublicContact | null {
  return readPublicContact(contactText(value));
}
