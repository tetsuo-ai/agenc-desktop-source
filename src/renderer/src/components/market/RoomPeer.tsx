import { useEffect, useState } from "react";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";

export function RoomPeer({ agents }: { agents: AgentView[] }) {
  const [open, setOpen] = useState(false),
    [host, setHost] = useState(""),
    [agent, setAgent] = useState(""),
    [digest, setDigest] = useState("");
  const [invite, setInvite] = useState(""),
    [share, setShare] = useState(""),
    [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{
      host?: string;
      serving?: boolean;
      pairedListener?: boolean;
    }>({}),
    [message, setMessage] = useState("");
  const api = window.agenc?.marketRoomPeer;
  const refresh = async () => setStatus((await api("status")) as typeof status);
  useEffect(() => {
    if (open)
      void refresh().catch(() =>
        setMessage("Could not read the room connection."),
      );
  }, [open]);
  if (!api) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    try {
      await work();
      await refresh();
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : "The room is unavailable. The draft is saved.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <button
        className="market-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Paired job room
      </button>
      {open && (
        <div>
          <p>
            {status.host
              ? "Paired with " +
                status.host +
                ". Market checks this room before taking a job."
              : "Pair a rehearsed service on a Mac or Linux computer to run its jobs."}
          </p>
          <label>
            Seller
            <select value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">Choose an agent</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Room invitation
            <textarea
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
          </label>
          <button
            className="market-button"
            disabled={busy || !agent || !invite}
            onClick={() =>
              void run(async () => {
                await api("pair", { agent, invitation: JSON.parse(invite) });
                setInvite("");
                setMessage("Room verified and paired.");
              })
            }
          >
            Verify and pair
          </button>
          {status.host && (
            <button
              className="market-button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api("forget");
                })
              }
            >
              Forget room
            </button>
          )}
          <details>
            <summary>Serve a rehearsed service from this computer</summary>

            <p>
              Pairing shares the rehearsed service files with the selected
              seller’s wallet computer.
            </p>
            <label>
              Rehearsed service digest
              <input
                value={digest}
                onChange={(e) => setDigest(e.target.value)}
              />
            </label>
            <label>
              This computer's address on the private network
              <input value={host} onChange={(e) => setHost(e.target.value)} />
            </label>
            <button
              className="market-button"
              disabled={busy || !agent || !host || !digest || status.serving}
              onClick={() =>
                void run(async () => {
                  const room = await api("serve", {
                    agent,
                    digest,
                    host,
                    port: 43739,
                  });
                  setShare(JSON.stringify(room));
                  setMessage(
                    "Give this private invitation to your wallet computer.",
                  );
                })
              }
            >
              Start room
            </button>
            {share && (
              <textarea
                aria-label="Private room invitation"
                readOnly
                value={share}
                onFocus={(e) => e.target.select()}
              />
            )}
            {status.pairedListener && !status.serving && (
              <button
                className="market-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("resume");
                  })
                }
              >
                Resume serving
              </button>
            )}
            {status.pairedListener && (
              <button
                className="market-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("stop");
                    setShare("");
                  })
                }
              >
                Revoke room pairing
              </button>
            )}
          </details>
          {message && <p role="status">{message}</p>}
        </div>
      )}
    </div>
  );
}
