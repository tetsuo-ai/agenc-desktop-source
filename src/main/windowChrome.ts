import type { BrowserWindowConstructorOptions } from "electron";

import { MAC_TRAFFIC_LIGHT_POSITION } from "../shared/windowChromeGeometry.js";

/** Platform chrome kept separate so tests exercise the production options. */
export function windowChromeOptions(
  platform: NodeJS.Platform,
): BrowserWindowConstructorOptions {
  if (platform === "darwin") {
    return {
      // Keep native traffic lights and window behavior, but let the renderer
      // own the full top strip instead of drawing a separate titled bar.
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
      vibrancy: "under-window",
      visualEffectState: "active",
      backgroundColor: "#00000000",
    };
  }

  if (platform === "linux") {
    return {
      // Rounded corners on Linux: frameless + transparent, the renderer
      // draws its own radius and window controls.
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
    };
  }

  if (platform === "win32") {
    return {
      // Same topbar as Linux: no native caption, the renderer draws the
      // window controls next to the pane tools. The window stays opaque so
      // Windows keeps snap, native resize edges and its own rounded corners.
      frame: false,
      backgroundColor: "#000000",
    };
  }

  return { backgroundColor: "#f4f5f9" };
}
