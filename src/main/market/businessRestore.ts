// Only the Desktop owner chooses the profile. The archive contains display drafts
// and immutable service inputs. Grants, pending approvals and rehearsal receipts
// are local to the device.
import { openNoFollow } from "../openNoFollow.js";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  serviceRehearsalKey,
  parseBusinessManifest,
} from "../../vendor/agenc-wallet/business-manifest.js";
import type {
  PortableBusiness,
  PortableDraft,
  PortableService,
} from "../../vendor/agenc-wallet/business.js";

const sha = /^[0-9a-f]{64}$/;
const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
const limit = 8 * 1024 * 1024;
export interface ServiceSource {
  agentId: string;
  listingId: string;
  version: string;
  manifest: string;
}

async function bounded(file: string, max: number): Promise<Buffer> {
  const fd = await openNoFollow(file);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > max)
      throw new Error("A business file exceeds the backup limit.");
    return await fd.readFile();
  } finally {
    await fd.close();
  }
}

async function readDrafts(file: string): Promise<PortableDraft[]> {
  let book;
  try {
    book = JSON.parse((await bounded(file, limit)).toString());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return Object.entries(
    book.drafts as Record<string, Omit<PortableDraft, "agentId">[]>,
  ).flatMap(([agentId, list]) =>
    list.map(
      ({ id, name, description, priceCents, createdAt, terms, lamports }) => ({
        agentId,
        id,
        name,
        description,
        priceCents,
        createdAt,
        terms,
        lamports,
      }),
    ),
  );
}

function serviceFiles(
  manifest: Buffer,
): Array<{ name: string; bytes: number; sha256: string }> {
  return parseBusinessManifest(JSON.parse(manifest.toString())).files;
}

/** References come from the active wallet's offers and its local drafts. */
export async function captureBusiness(
  bookFile: string,
  stateDir: string | ((agentId: string) => string),
  published: readonly ServiceSource[],
): Promise<PortableBusiness> {
  const drafts = await readDrafts(bookFile);
  const sources = [...published];
  for (const draft of drafts) {
    const terms = draft.terms as
      | { servicePin?: { digest: string } }
      | undefined;
    if (terms?.servicePin)
      sources.push({
        agentId: draft.agentId,
        listingId: draft.id,
        version: terms.servicePin.digest,
        manifest: terms.servicePin.digest,
      });
  }
  const services: PortableService[] = [];
  let total = 0;
  for (const ref of sources) {
    if (!sha.test(ref.manifest)) throw new Error("The service pin is invalid.");
    if (
      services.some(
        (s) =>
          s.agentId === ref.agentId &&
          s.listingId === ref.listingId &&
          s.version === ref.version,
      )
    )
      continue;
    const dir = join(
      typeof stateDir === "function" ? stateDir(ref.agentId) : stateDir,
      "service-bundles",
      ref.manifest,
    );
    if (!(await lstat(dir)).isDirectory())
      throw new Error("The service version is missing.");
    const manifest = await bounded(join(dir, "manifest.json"), 32768);
    if (digest(manifest) !== ref.manifest)
      throw new Error("The service manifest changed.");
    const assets = new Map([[ref.manifest, manifest]]);
    for (const file of serviceFiles(manifest)) {
      const bytes =
        assets.get(file.sha256) ??
        (await bounded(join(dir, file.sha256), file.bytes));
      if (bytes.length !== file.bytes || digest(bytes) !== file.sha256)
        throw new Error("A pinned service file changed.");
      assets.set(file.sha256, bytes);
    }
    total += [...assets.values()].reduce((n, b) => n + b.length, 0);
    if (total > limit)
      throw new Error("The pinned services exceed the backup limit.");
    services.push({
      ...ref,
      assets: [...assets].map(([sha256, bytes]) => ({
        sha256,
        base64: bytes.toString("base64"),
      })),
    });
  }
  return { version: 1, drafts, services };
}

/** Avoid carrying large service assets through the wallet's RPC frame. */
export async function withBusinessSnapshot<T>(
  walletDir: string,
  business: PortableBusiness,
  run: (id: string) => Promise<T>,
) {
  const id = randomBytes(16).toString("hex");
  const file = join(walletDir, "backup-business-" + id + ".json");
  await writeFile(file, JSON.stringify(business), { flag: "wx", mode: 0o600 });
  try {
    return await run(id);
  } finally {
    await rm(file, { force: true });
  }
}

export interface RestoredSource extends ServiceSource {
  manifestBytes: Buffer;
  files: Array<{ name: string; bytes: Buffer }>;
}

/** Use only after wallet restore has authenticated and checked the whole archive.
 * Rehearse these sources through the local room before clearing device consent. */
export async function readRestoredBusiness(walletDir: string) {
  let business: PortableBusiness;
  try {
    business = JSON.parse(
      (
        await bounded(
          join(walletDir, "restored-business.json"),
          20 * 1024 * 1024,
        )
      ).toString(),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const sources: RestoredSource[] = business.services.map(
    ({ assets, ...ref }) => {
      const bytes = new Map(
        assets.map((a) => [a.sha256, Buffer.from(a.base64, "base64")]),
      );
      const manifestBytes = bytes.get(ref.manifest);
      if (!manifestBytes || digest(manifestBytes) !== ref.manifest)
        throw new Error("Verify the restored service manifest.");
      const files = serviceFiles(manifestBytes).map((f) => {
        const data = bytes.get(f.sha256);
        if (!data || data.length !== f.bytes || digest(data) !== f.sha256)
          throw new Error("Verify the restored service file.");
        return { name: f.name, bytes: data };
      });
      return { ...ref, manifestBytes, files };
    },
  );
  return { drafts: business.drafts, sources };
}

/** Swap the book while MarketOffers is stopped. Preserve the destination's
 * former book. Its pending approvals and retired flags belong to another wallet. */
export async function installRestoredDrafts(
  bookFile: string,
  drafts: PortableDraft[],
) {
  const byAgent: Record<string, Omit<PortableDraft, "agentId">[]> =
    Object.create(null);
  for (const { agentId, ...draft } of drafts)
    (byAgent[agentId] ??= []).push(draft);
  await mkdir(dirname(bookFile), { recursive: true, mode: 0o700 });
  const suffix = randomBytes(12).toString("hex");
  const tmp = bookFile + "." + suffix + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify({ drafts: byAgent, retired: {} }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    try {
      await copyFile(
        bookFile,
        bookFile + ".replaced-" + suffix,
        constants.COPYFILE_EXCL,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(tmp, bookFile);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Call after this owner approves the new device and the room is ready. Only a
 * fresh execution returning C's exact immutable pin can authorize the service. */
export async function rehearseRestoredBusiness(
  walletDir: string,
  restoredAt: number,
  rehearse: (source: RestoredSource) => Promise<{ digest: string }>,
) {
  const restored = await readRestoredBusiness(walletDir);
  const digests = new Set<string>();
  for (const source of restored?.sources ?? []) {
    const key = serviceRehearsalKey(source.agentId, source.manifest);
    if (digests.has(key)) continue;
    if ((await rehearse(source)).digest !== source.manifest)
      throw new Error(
        "The fresh room rehearsal returned a different service pin.",
      );
    digests.add(key);
  }
  const file = join(walletDir, "business-rehearsals.json");
  const tmp = file + "." + randomBytes(12).toString("hex");
  try {
    await writeFile(
      tmp,
      JSON.stringify({ restoredAt, services: [...digests].sort() }),
      { mode: 0o600, flag: "wx", flush: true },
    );
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
