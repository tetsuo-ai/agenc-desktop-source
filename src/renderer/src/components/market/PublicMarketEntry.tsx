import { type ComponentType } from "react";
import { PublicMarketBrowser } from "./PublicMarketBrowser.js";
import type {
  DiscoveryPage,
  DiscoveryQuery,
} from "../../../../vendor/agenc-wallet/discovery.js";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall } from "../../market.js";

export type PublicSelection = { kind: "service" | "task"; id: string };
interface TaskPage {
  ok: boolean;
  message: string;
  tasks?: Array<{
    pda: string;
    title: string;
    reward_usd: string | null;
    reward_sol: string | null;
    deadline_utc: string | null;
    min_reputation: number;
    required_capabilities: string;
  }>;
  next_cursor?: string | null;
}
interface Catalog {
  readServices(query: DiscoveryQuery): Promise<DiscoveryPage>;
  readTasks(query: { cursor?: string }): Promise<TaskPage>;
  readInquiries(identity: { listing: string }): Promise<unknown>;
  onAskProvider(service: ServiceView): void;
  onSelectJob(task: string): void;
  onSelectService(service: ServiceView): void;
}
type Browser = ComponentType<Catalog>;
export function publicAccess() {
  return (
    window.agenc as typeof window.agenc & {
      marketPublicTasks?: (query: { cursor?: string }) => Promise<TaskPage>;
    }
  ).marketPublicTasks;
}
const readInquiries = async ({ listing }: { listing: string }) => {
  const result = await window.agenc.marketCall("listings.inquiries", {
    listing,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.result;
};
const readServices = (query: DiscoveryQuery) =>
  marketCall("market.find", query);
export function PublicMarketEntry({
  select,
}: {
  select: (target?: PublicSelection) => void;
}) {
  // E's catalog panel, imported directly now that both tracks are merged.
  const Browser: Browser = PublicMarketBrowser as unknown as Browser;
  const readTasks = publicAccess();
  return (
    <section>
      {readTasks && (
          <Browser
            readInquiries={readInquiries}
            onAskProvider={(service) =>
              select({ kind: "service", id: service.listing })
            }
            readServices={readServices}
            readTasks={readTasks}
            onSelectJob={(id) => select({ kind: "task", id })}
            onSelectService={(service) =>
              select({ kind: "service", id: service.listing })
            }
          />
      )}
      <button className="market-button" onClick={() => select()}>
        Open my wallet
      </button>
    </section>
  );
}
