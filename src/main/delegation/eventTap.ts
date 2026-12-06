/**
 * One place every IPC event to the windows passes through, so the delegation
 * host can show a child chat's asks on its parent and see a child's turn end.
 * Unset (the switch off), events pass unchanged.
 */
import type { IpcEvent } from "../../shared/types.js";
import type { DelegationHost } from "./delegationHost.js";

let host: DelegationHost | null = null;

let checkpointObserver: ((event: IpcEvent) => Promise<void>) | undefined;
export function setCheckpointObserver(observe: typeof checkpointObserver): void { checkpointObserver = observe; }

export function setDelegationHost(value: DelegationHost | null): void { host = value; }

/** The delegation host, when the switch is on and it was made. */
export function delegationHost(): DelegationHost | null { return host; }

export function tapEvent(event: IpcEvent): IpcEvent {
  void checkpointObserver?.(event).catch(() => undefined);
  if (host === null) return event;
  try { return host.observe(event); }
  catch (error) {
    console.warn(`delegation: ${error instanceof Error ? error.message : String(error)}`);
    return event;
  }
}
