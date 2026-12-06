import { useLayoutEffect } from "react";
import { createBrowserSuspensionController } from "./browserSuspension.js";

const browserCover = createBrowserSuspensionController(suspended =>
  // Component previews may not install the native browser bridge.
  window.agenc?.browserSuspend?.(suspended),
);

/** Temporarily hide the native page, retaining its tabs and agent execution. */
export function useBrowserSuspension(covered: boolean): void {
  useLayoutEffect(() => {
    if (covered) return browserCover.acquire();
    browserCover.sync();
  }, [covered]);
}

/** A lease taken outside React's effect order; the returned function gives it back. */
export function acquireBrowserCover(): () => void {
  return browserCover.acquire();
}
