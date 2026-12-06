import { ChildHireSettings } from "./ChildHireCard.js";
import type { ChildHirePolicy } from "../../../../vendor/agenc-wallet/child-hire.js";
import type { ComponentProps } from "react";
import type { SellerTermsEditor } from "./SellerTermsEditor.js";

type Fields = ComponentProps<typeof SellerTermsEditor>;
type Rehearse = Fields extends { rehearse?: infer R }
  ? NonNullable<R>
  : (draft: unknown, sample: string) => Promise<unknown>;

/** The room host binds its own profile and the selected seller. */
export function roomRehearsal(agentId: string) {
  const host = window.agenc as typeof window.agenc & {
    marketRehearse?: (
      agentId: string,
      ...args: Parameters<Rehearse>
    ) => ReturnType<Rehearse>;
  };
  return { rehearse: host.marketRehearse?.bind(host, agentId) };
}

export function SupplierSettings({
  editor,
  seller,
  disabled,
}: {
  editor: Fields["editor"];
  seller: string;
  disabled: boolean;
}) {
  const form = editor as Fields["editor"] & {
    childPolicy?: ChildHirePolicy | null;
    setChildPolicy?: (policy: ChildHirePolicy | null) => void;
  };
  if (!form.setChildPolicy) return null;
  return (
    <fieldset disabled={disabled}>
      <ChildHireSettings
        seller={seller}
        initial={form.childPolicy ?? null}
        onSave={async (policy) => form.setChildPolicy!(policy)}
      />
    </fieldset>
  );
}
