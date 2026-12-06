import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  captureBusiness,
  installRestoredDrafts,
  rehearseRestoredBusiness,
  readRestoredBusiness,
  withBusinessSnapshot,
} from "./businessRestore.js";
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "business-host-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it("archives the pinned bytes and only the draft records, then stages sources for fresh rehearsal", async () => {
  const code = "print('sample')";
  const manifest = JSON.stringify({
    version: 1,
    entry: "entry.py",
    outputs: ["out.txt"],
    seconds: 20,
    tools: ["guest-python"],
    runtimeDigest: "a".repeat(64),
    permissionDigest: "b".repeat(64),
    capabilities: "1",
    files: [{ name: "entry.py", sha256: hash(code), bytes: code.length }],
  });
  const ref = {
    agentId: "seller",
    listingId: "service",
    version: "1",
    manifest: hash(manifest),
  };
  const bundle = join(dir, "service-bundles", ref.manifest);
  await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, "manifest.json"), manifest);
  await writeFile(join(bundle, hash(code)), code);
  await writeFile(join(bundle, "passed.json"), '{"device":"old-host"}');
  const book = join(dir, "market-offers.json");
  const draft = {
    id: "draft",
    name: "Report",
    description: "PDF report",
    priceCents: 80,
    createdAt: 21,
  };
  await writeFile(
    book,
    JSON.stringify({
      drafts: { seller: [draft] },
      retired: { seller: ["old-service"] },
      pending: ["obsolete"],
    }),
  );
  const business = await captureBusiness(book, dir, [ref]);
  expect(business.drafts).toEqual([{ ...draft, agentId: "seller" }]);
  expect(business.services[0]?.assets.map((a) => a.sha256)).toEqual([
    ref.manifest,
    hash(code),
  ]);
  await withBusinessSnapshot(dir, business, async (id) => {
    expect(
      JSON.parse(
        await readFile(join(dir, "backup-business-" + id + ".json"), "utf8"),
      ),
    ).toEqual(business);
  });
  expect(
    (await readdir(dir)).some((name) => name.startsWith("backup-business-")),
  ).toBe(false);
  await writeFile(
    join(dir, "restored-business.json"),
    JSON.stringify(business),
  );
  const restored = await readRestoredBusiness(dir);
  expect(restored!.sources[0]?.files[0]?.bytes.toString()).toBe(code);
  await expect(
    rehearseRestoredBusiness(dir, 80, async () => ({ digest: hash("other") })),
  ).rejects.toThrow(/different/);
  await rehearseRestoredBusiness(dir, 80, async (source) => ({
    digest: source.manifest,
  }));
  expect(
    JSON.parse(await readFile(join(dir, "business-rehearsals.json"), "utf8")),
  ).toEqual({
    restoredAt: 80,
    services: [JSON.stringify([ref.agentId, ref.manifest])],
  });
  await installRestoredDrafts(book, restored!.drafts);
  expect(JSON.parse(await readFile(book, "utf8"))).toEqual({
    drafts: { seller: [draft] },
    retired: {},
  });
  expect(
    (await readdir(dir)).some((name) =>
      name.startsWith("market-offers.json.replaced-"),
    ),
  ).toBe(true);
  await writeFile(join(bundle, hash(code)), code.toUpperCase());
  await expect(captureBusiness(book, dir, [ref])).rejects.toThrow(/changed/);
});

it("refuses symlinked service versions and invalid hashes before opening a file", async () => {
  const hashValue = "a".repeat(64);
  await mkdir(join(dir, "service-bundles"));
  await symlink(dir, join(dir, "service-bundles", hashValue), "dir");
  const ref = {
    agentId: "seller",
    listingId: "listing",
    version: "v1",
    manifest: hashValue,
  };
  await expect(captureBusiness(join(dir, "empty"), dir, [ref])).rejects.toThrow(
    /missing/,
  );
  await expect(
    captureBusiness(join(dir, "empty"), dir, [
      { ...ref, manifest: "../other" },
    ]),
  ).rejects.toThrow(/invalid/);
});
