import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { OfferLine } from "./marketOffers.js";
import { exactPrice, sellerFields, toolTerms } from "./sellerToolTerms.js";

export const portableTerms = z
  .object({
    name: z.string().trim().min(1).max(32),
    description: z.string().trim().min(1).max(280),
    price_usd: z.number().positive().max(100_000).optional(),
    ...sellerFields,
  })
  .strict();

const hash = (data: string) => createHash("sha256").update(data).digest("hex");
const idSchema = z.string().regex(/^[a-f0-9]{64}$/);
const document = z
  .object({ version: z.literal(1), terms: portableTerms })
  .strict();

function checked(input: unknown) {
  const terms = portableTerms.parse(input);
  if (!exactPrice(terms) && !terms.price_usd)
    throw new Error("Give the service a price.");
  toolTerms(terms);
  return terms;
}

/** Only the owner's public service terms travel. Import always goes through a fresh proposal. */
export class PortableOffers {
  constructor(private readonly root: string) {}

  save(network: string, agent: string, input: unknown) {
    const draft = { version: 1 as const, terms: checked(input) };
    const bytes = JSON.stringify(draft, null, 2) + "\n";
    const id = hash(bytes);
    const directory = join(this.root, hash(JSON.stringify([network, agent])));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, id + ".json");
    const temp = path + "." + randomUUID();
    try {
      writeFileSync(temp, bytes, { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, path);
    } finally {
      rmSync(temp, { force: true });
    }
    return {
      draft_id: id,
      draft_path: path,
      draft,
      resume:
        "Call market_offer with action import_draft and draft_id here, or pass the saved draft on another installation.",
    };
  }

  read(network: string, agent: string, id: unknown) {
    const safe = idSchema.parse(id);
    const path = join(
      this.root,
      hash(JSON.stringify([network, agent])),
      safe + ".json",
    );
    const bytes = readFileSync(path, "utf8");
    if (hash(bytes) !== safe)
      throw new Error(
        "The saved draft changed. Import the public terms again.",
      );
    return this.import(JSON.parse(bytes));
  }

  import(value: unknown) {
    return checked(document.parse(value).terms);
  }

  fromService(network: string, agent: string, service: OfferLine) {
    const t = service.terms;
    return this.save(network, agent, {
      name: service.name,
      description: service.description,
      ...(service.price_lamports
        ? { price_lamports: service.price_lamports }
        : { price_usd: Number(service.price.replace(/[$,]/g, "")) }),
      ...(t && {
        ...(t.servicePin && { service_pin: t.servicePin }),
        category: t.category,
        tags: t.tags,
        inputs: t.inputs,
        outputs: t.outputs,
        max_open_jobs: t.maxOpenJobs,
        delivery_secs: t.deliverySecs,
        operator: t.operator,
        operator_fee_bps: t.operatorFeeBps,
      }),
    });
  }
}
