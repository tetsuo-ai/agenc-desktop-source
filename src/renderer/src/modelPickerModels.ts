import { ownValue } from "../../shared/ownValue.js";
import type { LocalModelDetail } from "../../shared/types.js";
import { KIMI_PROVIDER_ID } from "../../shared/kimiProvider.js";
import {
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../../shared/zaiProvider.js";

export interface PickerModelRow {
  readonly id: string;
  readonly label: string;
  readonly contextWindow?: number | null;
  readonly live?: boolean;
  readonly detail?: LocalModelDetail;
}

/** Providers whose successful account-scoped listing is the model truth. */
export function providerHasAuthoritativeModelDiscovery(
  providerId: string | null | undefined,
): boolean {
  const normalized = providerId?.trim().toLowerCase();
  return (
    normalized === "openai" ||
    normalized === "cerebras" ||
    normalized === "ollama-cloud" ||
    normalized === KIMI_PROVIDER_ID ||
    normalized === ZAI_PROVIDER_ID ||
    normalized === ZAI_CODING_PLAN_PROVIDER_ID
  );
}

/**
 * Merge a curated catalog with a provider listing. OpenAI, Cerebras, Kimi, and
 * Z.AI are special: their listings are credential/account scoped, so a successful
 * response is authoritative and curated rows not present in it must stay out.
 * This also keeps private Dedicated Endpoint ids that cannot live in the
 * checked-in public catalog. Other providers retain additive behavior.
 */
export function modelsForPicker(options: {
  readonly providerId: string | null | undefined;
  readonly curated: readonly PickerModelRow[];
  readonly discovered: readonly string[];
  readonly discoveredDetails?: Readonly<Record<string, LocalModelDetail>>;
  readonly discoveryCurrent: boolean;
}): readonly PickerModelRow[] {
  const discovered = options.discoveryCurrent
    ? [...new Set(options.discovered.map((id) => id.trim()))].filter(
        (id) => id.length > 0,
      )
    : [];
  const curatedById = new Map(options.curated.map((row) => [row.id, row]));
  const discoveredIds = new Set(discovered);
  const detailFor = (id: string): LocalModelDetail | undefined =>
    discoveredIds.has(id) ? ownValue(options.discoveredDetails, id) : undefined;
  const withLiveDetail = (row: PickerModelRow): PickerModelRow => {
    const detail = detailFor(row.id);
    return detail === undefined ? row : { ...row, detail };
  };

  const authoritativeDiscovery = providerHasAuthoritativeModelDiscovery(
    options.providerId,
  );
  if (authoritativeDiscovery && options.discoveryCurrent) {
    return discovered.map((id) => {
      const curated = curatedById.get(id);
      return withLiveDetail(curated ?? { id, label: id, live: true });
    });
  }

  return [
    ...options.curated.map(withLiveDetail),
    ...discovered
      .filter((id) => !curatedById.has(id))
      .map((id) => withLiveDetail({ id, label: id, live: true as const })),
  ];
}

/** Keep a valid choice, otherwise prefer a curated model the account lists. */
export function preferredAvailableModel(options: {
  readonly current: string | null | undefined;
  readonly preferred: readonly string[];
  readonly available: readonly string[];
}): string {
  const available = new Set(options.available);
  if (options.current != null && available.has(options.current)) {
    return options.current;
  }
  return (
    options.preferred.find((model) => available.has(model)) ??
    options.available[0] ??
    ""
  );
}
