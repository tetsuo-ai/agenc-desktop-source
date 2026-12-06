import { useEffect, useState } from "react";
import type { ProviderWait } from "../../../../shared/providerWait.js";
import { providerMeta } from "../../providerCatalog.js";

export function providerWaitReason(wait: ProviderWait): string {
  const name = providerMeta(wait.provider)?.name ?? (wait.provider || "The provider");
  return name + (wait.limited ? " is limiting requests." : " is not answering.");
}

export function ProviderWaitNotice({ wait, model, busy, retry, stop, changeModel }: {
  wait: ProviderWait; model?: string | undefined; busy: boolean;
  retry?: (() => void) | undefined; stop?: (() => void) | undefined; changeModel?: (() => void) | undefined;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if ((wait.retryAt === undefined && wait.pauseAt === undefined) || wait.capped) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [wait.retryAt, wait.pauseAt, wait.capped]);
  const pausing = wait.pauseAt !== undefined && (wait.retryAt === undefined || wait.pauseAt < wait.retryAt);
  const next = pausing ? wait.pauseAt : wait.retryAt;
  const remaining = next === undefined ? undefined : Math.max(0, Math.ceil((next - now) / 1000));
  const selected = wait.model ?? model;
  return <section className="notice-line chat-open tl-provider-wait" aria-label="Provider retry">
    <span>{providerWaitReason(wait)} {wait.stopFailed ? "Could not stop retries" : wait.capped ? "Pausing retries" :
      remaining === undefined ? "Waiting to retry" : pausing ? `Retries pause in ${remaining} s` : remaining > 0 ? `Next try in ${remaining} s` : "Trying again"}</span>
    {selected && <span>{selected}</span>}
    <div>{retry && <button disabled={busy} onClick={retry}>Retry now</button>}
      {stop && <button disabled={busy} onClick={stop}>Stop</button>}
      {changeModel && <button disabled={busy} onClick={changeModel}>Change model</button>}</div>
  </section>;
}
