import { readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";

function webAddress(value?: string): string | undefined {
  if (!value || value.length > 2000 || !/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password && url.href.length <= 2000) return url.href;
  } catch { /* Invalid address. */ }
}

/** Only the explicit browser toggle reads this file. Never pass its contents
 * to the address bar's search or local file handling. */
export function browserAddressFile(file: string) {
  return {
    read(): string | undefined {
      try {
        const stat = statSync(file);
        if (stat.isFile() && stat.size <= 2000) return webAddress(readFileSync(file, "utf8"));
      } catch { /* No saved address. */ }
    },
    write(value: string | undefined): void {
      const url = webAddress(value);
      try {
        if (url) writeFileSync(file, url, { mode: 0o600 });
        else unlinkSync(file);
      } catch { /* Browsing works without storage. */ }
    },
  };
}
