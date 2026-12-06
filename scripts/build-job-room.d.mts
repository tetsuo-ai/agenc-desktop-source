// Types for the parts of build-job-room.mjs that electron.vite.config.ts imports.
export const ROOM_ARCHES: readonly string[];
export function readPins(projectRoot?: string, arches?: readonly string[]): {
  pins: Record<string, unknown>;
  sources: Record<string, string>;
};
