import type { ConnectionPowerState } from "../shared/connections.js";

type PowerApi = { start(type: "prevent-app-suspension"): number; stop(id: number): void; isStarted(id: number): boolean };
/** Session-only preference: never silently resume access after relaunch. */
export class ConnectionPower {
  #keepAwake = false;
  #remoteEnabled = false;
  #id: number | null = null;
  constructor(private readonly power: PowerApi, private readonly platform: string) {}
  get state(): ConnectionPowerState {
    return { keepAwake: this.#keepAwake, active: this.#id !== null && this.power.isStarted(this.#id),
      supported: ["darwin", "linux", "win32"].includes(this.platform) };
  }
  setPreference(value: boolean): ConnectionPowerState { this.#keepAwake = value; this.#sync(); return this.state; }
  setRemoteEnabled(value: boolean): void { this.#remoteEnabled = value; this.#sync(); }
  dispose(): void { this.#remoteEnabled = false; this.#sync(); }
  #sync(): void {
    const enable = this.#keepAwake && this.#remoteEnabled && this.state.supported;
    if (enable && this.#id === null) this.#id = this.power.start("prevent-app-suspension");
    if (!enable && this.#id !== null) { this.power.stop(this.#id); this.#id = null; }
  }
}
