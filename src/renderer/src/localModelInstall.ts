/**
 * Installing a model, with its progress actually connected.
 *
 * This is three lines and it lives in its own file for one reason: the version
 * inlined in the component was `install: (tag) => localModelsInstall(tag)`,
 * which drops the flow's progress callback. TypeScript accepts that happily,
 * because a function taking fewer parameters is assignable to one taking more,
 * so nothing caught it and a three and a half gigabyte download ran with no
 * progress on screen at all.
 *
 * A seam that only exists inside a component is a seam no test can reach.
 * Out here it can be tested, and it is.
 */

import type {
  LocalModelInstallProgress,
  LocalModelInstallResult,
} from "../../shared/localModels.js";

/** The two calls this needs, so a test does not have to build a whole bridge. */
export interface InstallApi {
  readonly localModelsInstall: (tag: string) => Promise<LocalModelInstallResult>;
  readonly onLocalModelProgress: (
    listener: (progress: LocalModelInstallProgress) => void,
  ) => () => void;
}

/**
 * Pull a model, reporting progress for exactly as long as the pull runs.
 *
 * The subscription is torn down on the way out whatever happens, including a
 * failure or a cancel: a listener that outlives its download would keep
 * writing another download's percentages into a finished flow.
 */
export function installWithProgress(
  api: InstallApi,
  tag: string,
  onProgress: (progress: LocalModelInstallProgress) => void,
): Promise<LocalModelInstallResult> {
  const stop = api.onLocalModelProgress(onProgress);
  return api.localModelsInstall(tag).finally(stop);
}
