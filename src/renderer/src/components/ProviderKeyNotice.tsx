import type { ReactNode } from "react";

import type { WithheldProviderKey } from "../../../shared/withheldProviderKey.js";

/** One short line for the card, and the reason and the fix in full. */
function describe(entry: WithheldProviderKey): { readonly line: string; readonly detail: string } {
  const { key, variable, partnerKey, ownUrl } = entry;
  switch (entry.reason) {
    case "saved":
      return {
        line: `Saved ${key} is not used while ${variable} is set.`,
        detail: `${variable} points this provider to another server, and keys saved in AgenC are not sent there. Unset ${variable} and restart AgenC to use this key.`,
      };
    case "alias":
      return ownUrl !== undefined
        ? {
            line: `${key} is not used: ${variable} comes before ${ownUrl}.`,
            detail: `AgenC Core would send ${key} to ${variable} instead of ${ownUrl}, so ${key} is not sent. Set ${partnerKey} for ${variable}, or unset ${variable}, and restart AgenC.`,
          }
        : {
            line: `${key} is not used: ${variable} is set for ${partnerKey}.`,
            detail: `AgenC Core would send ${key} to ${variable}, the server set for ${partnerKey}, so ${key} is not sent.`,
          };
    case "shared":
      return {
        line: `${key} is not used: it belongs to ${variable}.`,
        detail: `${variable} is set, so ${key} belongs to that server, but another provider would send it to its public endpoint. Put the key in ${partnerKey} instead and restart AgenC.`,
      };
  }
}

/**
 * A provider key new sessions do not get, so it cannot reach a server it
 * does not belong to. Main decides this and sends only variable names.
 */
export function ProviderKeyNotice({ entry }: { readonly entry: WithheldProviderKey }): ReactNode {
  const { line, detail } = describe(entry);
  return (
    <div className="prov-line prov-error prov-key-notice" role="status" title={detail} aria-label={detail}>
      {line}
    </div>
  );
}
