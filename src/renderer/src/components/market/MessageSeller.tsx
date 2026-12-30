import { useEffect, useState } from "react";
import type { AgentView, ServiceView } from "../../../../vendor/agenc-wallet/types.js";

type Seller = { agent: string; authority: string; name: string; token: string };

// The search and hire form never wait for the public names.
export function useSellers(rows: readonly ServiceView[] | null) {
  const [sellers, set] = useState(new Map<string, Seller>());
  useEffect(() => {
    if (!rows?.length || !window.agenc.messageSeller) return;
    let current = true;
    const agents = [...new Set(rows.map(row => row.provider))];
    void window.agenc.marketCall("market.contacts", { agents }).then(answer => {
      if (!current) return;
      const contacts: Seller[] = answer.ok && Array.isArray(answer.result) ? answer.result : [];
      set(new Map(contacts.map(row => [row.agent, row])));
    }).catch(() => { if (current) set(new Map()); });
    return () => { current = false; };
  }, [rows]);
  return sellers;
}

export function MessageSeller({ seller, agents }: { seller?: Seller; agents?: readonly AgentView[] }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!seller || agents?.some(a => a.address === seller.authority || a.address === seller.agent)) return null;
  const open = async () => {
    setBusy(true);
    setFailed(false);
    try { await window.agenc.messageSeller!(seller.token); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className="market-inline">
    <span className="market-muted">Messages name <bdi>@{seller.name}</bdi></span>
    <button type="button" className="market-button" disabled={busy} onClick={open}>Message</button>
    {failed && <span role="alert" className="market-error">Could not open Messages. Try again.</span>}
  </div>;
}
