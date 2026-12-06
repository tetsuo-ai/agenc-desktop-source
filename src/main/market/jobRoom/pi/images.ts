import arm from "../../../../../packaging/job-room-pi/aarch64.json";
import linux from "../../../../../packaging/job-room-pi/x86_64.json";
import type { RoomPins } from "../pins.js";

export const piPins: RoomPins = {
  aarch64: { ...arm, arch: "aarch64" },
  x86_64: { ...linux, arch: "x86_64" },
};
