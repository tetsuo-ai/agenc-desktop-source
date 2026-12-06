import type {
  ChildHireRequest,
  ChildHireView,
  ChildResult,
  ChildRoomGrant,
} from "../../../vendor/agenc-wallet/child-hire.js";

export const childRequestTool = {
  name: "request_supplier",
  description:
    "Ask the seller to approve one supplier for this job. The brief and required outputs will be public.",
  inputSchema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["listing", "brief", "outputs"],
    properties: {
      listing: { type: "string" },
      brief: { type: "string", maxLength: 4000 },
      outputs: { type: "array", maxItems: 6, items: { type: "string" } },
    },
  },
};

export function publicSupplierRequest(input: unknown): ChildHireRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const keys = Object.keys(input);
  if (keys.length !== 3 || !keys.every(key => Object.hasOwn(childRequestTool.inputSchema.properties, key))) return null;
  const { listing, brief, outputs } = input as Partial<ChildHireRequest>;
  const limits = childRequestTool.inputSchema.properties;
  if (typeof listing !== "string" || !listing || typeof brief !== "string" || brief.length > limits.brief.maxLength ||
      !Array.isArray(outputs) || outputs.length > limits.outputs.maxItems) return null;
  for (const output of outputs) if (typeof output !== "string") return null;
  return { listing, brief, outputs };
}

interface ChildRoomHost {
  /** Resolve from the authenticated live room each time, including after reconnect. */
  grant(): Promise<ChildRoomGrant>;
  request(grant: ChildRoomGrant, input: ChildHireRequest, shareGrant?: string): Promise<ChildHireView>;
  timeline(parent: string): Promise<ChildHireView | null>;
  /** Present only on the executor launched by takeChildResume for this receipt. */
  currentRunReceipt?(): string | undefined;
  delivery(grant: ChildRoomGrant): Promise<ChildResult>;
  acknowledgeImport(grant: ChildRoomGrant, receipt: string): Promise<void>;
  /** Stop the model turn. Reopening a waiting room must not start a model. */
  park(grant: ChildRoomGrant, key: string): Promise<void>;
  /** Stage with the worker's stageChildResult and mount read-only in this room. */
  importForRoom(grant: ChildRoomGrant, result: ChildResult): Promise<void>;
  /** Queue a durable run keyed by receipt. Duplicate enqueue returns the same run. */
  resumeOnce(grant: ChildRoomGrant, receipt: string): Promise<void>;
}

export function createChildRoomHooks(host: ChildRoomHost) {
  return {
    async request(input: unknown) {
      const request = publicSupplierRequest(input);
      if (!request) throw new Error("Choose a listing, a public brief and up to six outputs.");
      const grant = await host.grant();
      // The buyer's signed share grant reaches the seller's wallet through the order
      // exchange; the wallet fills in the commitment. The room sends only public fields.
      const view = await host.request(grant, request);
      if (["approval", "dispatching", "awaiting-publication", "funded", "expired"].includes(view.phase))
        await host.park(grant, view.purchaseKey);
      return { phase: view.phase, purchaseKey: view.purchaseKey, cutoff: view.cutoff };
    },
    async resume() {
      const grant = await host.grant();
      let view;
      try {
        view = await host.timeline(grant.parentTask);
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "NOT_FOUND")
          return false;
        throw error;
      }
      if (!view) return false;
      if (view.parent.task !== grant.parentTask || view.sellerAgentId !== grant.sellerAgentId)
        throw new Error("The supplier request belongs to another room.");
      if (view.parent.status !== "working") return true;
      if (["declined", "failed"].includes(view.phase) || view.child.status === "refunded") return false;
      if (view.returnTimedOut && !view.importReceipt) {
        const receipt = "timeout:" + view.purchaseKey;
        if (host.currentRunReceipt?.() === receipt) return false;
        await host.resumeOnce(grant, receipt);
        return true;
      }
      if (view.phase === "imported" && view.importReceipt) {
        await host.acknowledgeImport(grant, view.importReceipt);
        if (host.currentRunReceipt?.() === view.importReceipt) return false;
        await host.resumeOnce(grant, view.importReceipt);
        return true;
      }
      // true tells C's pre-turn hook to leave the existing room parked.
      if (view.phase !== "funded" || !view.child.task || !["delivered", "paid"].includes(view.child.status))
        return true;
      const result = await host.delivery(grant);
      if (
        result.roomId !== grant.roomId ||
        result.parentTask !== grant.parentTask ||
        result.claimedAt !== grant.claimedAt ||
        result.purchaseKey !== view.purchaseKey ||
        result.childTask !== view.child.task
      )
        throw new Error("The supplier returned a result for another job.");
      await host.importForRoom(grant, result);
      await host.acknowledgeImport(grant, result.receipt);
      await host.resumeOnce(grant, result.receipt);
      return true;
    },
  };
}

type Methods = import("../../../vendor/agenc-wallet/child-hire.js").ChildHireMethods;
export type ChildOwnerCall = <M extends keyof Methods>(
  method: M,
  params: Methods[M]["params"],
) => Promise<Methods[M]["result"]>;

/** Every part fits the ordinary wallet socket even for an eight-file delivery. */
export async function readRoomChildResult(call: ChildOwnerCall, grant: ChildRoomGrant): Promise<ChildResult> {
  const { textBytes, files: listed, ...binding } = await call("child.delivery", { grant });
  async function part(name: string, total: number) {
    if (!Number.isSafeInteger(total) || total < 0 || total > 262144)
      throw new Error("The supplier part exceeds the room limit.");
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < total) {
      const chunk = await call("child.part", { grant, receipt: binding.receipt, part: name, offset });
      const bytes = Buffer.from(chunk.base64, "base64");
      if (chunk.total !== total || !bytes.length || bytes.length > 24 * 1024 || bytes.length + offset > total)
        throw new Error("The supplier part changed during import.");
      offset += bytes.length;
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  }
  if (listed.length > 8) throw new Error("Too many supplier files.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await part("text", textBytes));
  const files = [];
  for (const f of listed) files.push({ ...f, base64: (await part(f.name, f.bytes)).toString("base64") });
  return { ...binding, text, files };
}
