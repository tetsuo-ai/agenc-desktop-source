import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { browserAddressFile } from "./browserAddress.js";

it("checks addresses before saving and again on open, including the 2000 character boundary", () => {
  const dir = mkdtempSync(join(tmpdir(), "address-"));
  try {
    const file = join(dir, "page");
    const store = browserAddressFile(file);
    const longest = "https://example.test/".padEnd(2000, "q");
    for (const url of ["http://localhost:3000/", longest]) {
      store.write(url);
      expect(browserAddressFile(file).read()).toBe(url);
    }
    for (const url of ["bad", "file:///tmp/a", "data:text/html,test", "about:blank", "blob:https://example.test/id",
      "https://x@host.test/", "http://:pw@host.test/", "https://x:y@host.test/", longest + "a"]) {
      store.write(url);
      expect(store.read()).toBeUndefined();
      writeFileSync(file, url);
      expect(store.read()).toBeUndefined();
    }
    store.write(longest);
    store.write(undefined);
    expect(store.read()).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
