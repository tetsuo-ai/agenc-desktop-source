/**
 * Native macOS traffic lights do not follow Electron's page zoom. Keep the
 * renderer-owned chrome at one physical size so its controls stay on the
 * same row at every UI-size preference.
 */
export const WINDOW_CHROME_PHYSICAL_HEIGHT = 44;
export const WINDOW_CHROME_PHYSICAL_TOP_PADDING = 8;
/** Electron positions the native control cluster, whose visible dot center
 *  sits eight physical pixels below the configured y coordinate. */
export const MAC_TRAFFIC_LIGHT_VISUAL_CENTER_OFFSET = 8;
export const MAC_TRAFFIC_LIGHT_POSITION = { x: 18, y: 18 } as const;

/**
 * Frameless shells: Linux and Windows drop the native title bar, so the
 * renderer draws minimize, maximize and close in the topbar and every
 * full-window view must mount that strip. macOS keeps native traffic lights.
 */
export function usesRendererWindowControls(platform: string): boolean {
  return platform === "linux" || platform === "win32";
}

export interface WindowChromeCssMetrics {
  readonly height: number;
  readonly paddingTop: number;
}

export function clampUiZoom(zoom: number): number {
  return Math.min(1.4, Math.max(0.8, zoom));
}

export function windowChromeCssMetrics(zoom: number): WindowChromeCssMetrics {
  const clamped = clampUiZoom(zoom);
  return {
    height: WINDOW_CHROME_PHYSICAL_HEIGHT / clamped,
    paddingTop: WINDOW_CHROME_PHYSICAL_TOP_PADDING / clamped,
  };
}

export function rendererChromeCenter(zoom: number): number {
  const metrics = windowChromeCssMetrics(zoom);
  return ((metrics.height + metrics.paddingTop) / 2) * clampUiZoom(zoom);
}

export function nativeTrafficLightCenter(): number {
  return (
    MAC_TRAFFIC_LIGHT_POSITION.y + MAC_TRAFFIC_LIGHT_VISUAL_CENTER_OFFSET
  );
}
