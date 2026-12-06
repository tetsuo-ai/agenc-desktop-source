import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { LoginRefused } from "./types.js";
import type { HostLogins, paidAgentStore } from "../paidAgent.js";

type Choice = "codex-plan" | "claude-code";

/** A Settings check leaves the current agent in place. Use reads the same account again before saving. */
export function paidLoginSelection(store: ReturnType<typeof paidAgentStore>, logins: HostLogins,
  ready: (choice: Choice) => boolean, scope: () => string) {
  const salt = randomBytes(32);
  let pending: AbortController | undefined;
  let checked: { receipt: string; fingerprint: string; scope: string } | undefined;

  function cancel() {
    pending?.abort();
    checked = undefined;
  }

  function select(choice: Choice, checkOnly: true): Promise<string>;
  function select(choice: Choice, checkOnly: false, receipt?: string): Promise<void>;
  async function select(choice: Choice, checkOnly: boolean, receipt?: string): Promise<string | void> {
    const previous = checked;
    cancel();
    const before = scope();
    const stop = new AbortController();
    pending = stop;
    const harness = choice === "claude-code" ? "claude" : "codex";
    const login = logins[harness];
    try {
      if (!login || !ready(choice)) throw new Error("Check the job room and secure storage.");
      let cred = await login.current();
      if (!cred || cred.expires <= Date.now() + 60_000) cred = await store.renewHost(harness, stop.signal);
      await login.verifyIdentity?.(cred, stop.signal);
      const latest = await login.current();
      stop.signal.throwIfAborted();
      if (!ready(choice) || scope() !== before || latest?.subject !== cred.subject || latest.access !== cred.access ||
          latest.expires <= Date.now()) throw new Error("The login changed. Check again.");
      const fingerprint = createHmac("sha256", salt).update(JSON.stringify([choice, latest.subject, latest.access])).digest("hex");
      if (checkOnly) {
        checked = { receipt: randomUUID(), fingerprint, scope: before };
        return checked.receipt;
      }
      if (receipt !== undefined && (previous?.receipt !== receipt || previous.fingerprint !== fingerprint || previous.scope !== before))
        throw new Error("The login changed. Check again.");
      await store.saveHost(choice, latest);
    } catch (error) {
      const hint = error instanceof LoginRefused && await login?.hint?.();
      throw hint ? new LoginRefused(hint, false) : error;
    } finally { if (pending === stop) pending = undefined; }
  }
  return {
    cancel,
    check: (choice: Choice) => select(choice, true),
    use: (choice: Choice, receipt?: string) => select(choice, false, receipt),
  };
}
