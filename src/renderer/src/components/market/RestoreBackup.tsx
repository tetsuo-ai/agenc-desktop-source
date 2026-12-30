import { useEffect, useId, useRef, useState } from "react";
import type { MarketBackupInfo } from "../../../../shared/market.js";
import { dayText } from "../../market.js";
import { Sheet, focusOnLoss, useFocusBack } from "./parts.js";

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

function backupLine(info: MarketBackupInfo): string {
  const agents = `${info.agents} ${info.agents === 1 ? "agent" : "agents"}`;
  return `Saved on ${dayText(info.createdAt)}. It holds the balance ${shortAddress(info.main)} and ${agents}.`;
}

/**
 * Bring back a balance and its agents from a backup file: on Home over what is here, and while the key to the money
 * does not open (LockedMoney.tsx), when it is a way back in.
 */
export function RestoreBackup({ id, holdsMoney, onNotice, refresh, onClose }: {
  readonly id?: string;
  /** What is here now may hold money, and it can still be backed up. */
  readonly holdsMoney: boolean;
  /** Says something above the whole screen: a restore restarts Market, and this sheet with it. */
  readonly onNotice: (text: string) => void;
  readonly refresh: () => void;
  readonly onClose: () => void;
}) {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const privacyHint = useId();
  const choose = useRef<HTMLButtonElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const keep = useFocusBack(busy, passwordInput);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ readonly handle: string; readonly info: MarketBackupInfo } | null>(null);
  const pick = (): void => {
    setBusy(true);
    setError(null);
    void window.agenc
      .marketBackupPick()
      .then((answer) => {
        if (answer.ok) setPicked(answer);
        else if (!answer.cancelled) setError(answer.message);
      })
      .catch(() => setError("That file could not be read."))
      .finally(() => setBusy(false));
  };
  const restore = (): void => {
    if (picked === null) return;
    setBusy(true);
    setError(null);
    void window.agenc
      .marketBackupRestore(picked.handle, password)
      .then((answer) => {
        if (answer.ok) {
          onNotice(`Restored. Your balance and agents are the ones from your backup of ${dayText(answer.info.createdAt)}.${answer.note === undefined ? "" : ` ${answer.note}`}`);
          if (alive.current) onClose();
          refresh();
        } else if (alive.current) {
          // A wrong password is caught before anything is stopped: say so here.
          setError(answer.message);
        } else {
          onNotice(`The backup was not restored. ${answer.message}`);
        }
      })
      .catch(() => {
        if (alive.current) setError("The backup could not be restored. Nothing was changed.");
        else onNotice("The backup was not restored. Nothing was changed.");
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  };
  return (
    <Sheet id={id} title="Restore from a backup" onClose={onClose}>
      {picked === null ? (
        <>
          <p>Bring back a balance and its agents from a backup file you saved earlier, on this or another computer.</p>
          <p className="market-muted" id={privacyHint}>Keep backup files private. Use only a backup you recognize.</p>
          {error && <p className="market-error" role="alert">{error}</p>}
          <div className="market-actions">
            <button type="button" className="market-button market-button-primary" disabled={busy} aria-describedby={privacyHint} ref={choose} onClick={event => { keep(event); pick(); }}>
              {busy ? "Opening…" : "Choose the backup file"}
            </button>
            <button type="button" className="market-button" disabled={busy} onClick={onClose}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p>{backupLine(picked.info)}</p>
          <p className="market-warn-box">
            Restoring replaces the balance and the agents on this computer with the ones in the backup. What is here now is moved aside on this
            computer, not deleted.
            {holdsMoney && " Back it up first. You could lose access to its money."}
          </p>
          <label className="market-field">
            <span>The backup's password</span>
            <input type="password" autoComplete="off" ref={passwordInput} value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && password.length > 0 && !busy) { keep(event); restore(); }
              }} />
          </label>
          {error && <p className="market-error" role="alert">{error}</p>}
          <div className="market-actions">
            <button type="button" className="market-button market-button-danger" disabled={busy || password.length === 0} onClick={event => { keep(event); restore(); }}>
              {busy ? "Restoring…" : "Replace what is here"}
            </button>
            <button type="button" className="market-button" disabled={busy} ref={focusOnLoss(choose)} onClick={() => { setPicked(null); setPassword(""); setError(null); }}>
              Choose another file
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
