import type { AgencPreloadApi } from "../../preload/index.js";

/** Same renderer contract with an explicit non-native platform. */
export type RendererApi = Omit<AgencPreloadApi, "platform"> & {
  readonly platform: AgencPreloadApi["platform"] | "browser";
};
