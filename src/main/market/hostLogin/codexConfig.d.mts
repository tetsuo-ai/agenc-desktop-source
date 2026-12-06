export type StoreMode = "file" | "auto" | "keyring" | "ephemeral";
export function readStoreMode(path: string, maxBytes: number): StoreMode | null;
