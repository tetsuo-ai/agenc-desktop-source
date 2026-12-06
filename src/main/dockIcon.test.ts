import { describe, expect, it, vi } from "vitest";

import {
  synchronizeDockIcon,
  type DockIconAppearanceSource,
} from "./dockIcon.js";

class Appearance implements DockIconAppearanceSource {
  shouldUseDarkColors = true;
  listener: (() => void) | undefined;

  on(event: "updated", listener: () => void): void {
    expect(event).toBe("updated");
    this.listener = listener;
  }

  removeListener(event: "updated", listener: () => void): void {
    expect(event).toBe("updated");
    if (this.listener === listener) this.listener = undefined;
  }
}

describe("macOS dock icon appearance", () => {
  it("uses the dark icon first and switches to the light icon", () => {
    const appearance = new Appearance();
    const setIcon = vi.fn();
    const dispose = synchronizeDockIcon({
      dock: { setIcon },
      appearance,
      darkIcon: "dark.png",
      lightIcon: "light.png",
    });

    expect(setIcon).toHaveBeenLastCalledWith("dark.png");
    appearance.shouldUseDarkColors = false;
    appearance.listener?.();
    expect(setIcon).toHaveBeenLastCalledWith("light.png");

    dispose();
    expect(appearance.listener).toBeUndefined();
  });

  it("is a no-op when the process has no Dock", () => {
    const appearance = new Appearance();
    const dispose = synchronizeDockIcon({
      dock: undefined,
      appearance,
      darkIcon: "dark.png",
      lightIcon: "light.png",
    });

    expect(appearance.listener).toBeUndefined();
    expect(dispose()).toBeUndefined();
  });

  it("contains native Dock failures on initial and later updates", () => {
    const appearance = new Appearance();
    const setIcon = vi.fn(() => {
      throw new Error("Dock unavailable");
    });

    expect(() =>
      synchronizeDockIcon({
        dock: { setIcon },
        appearance,
        darkIcon: "dark.png",
        lightIcon: "light.png",
      }),
    ).not.toThrow();
    expect(() => appearance.listener?.()).not.toThrow();
    expect(setIcon).toHaveBeenCalledTimes(2);
  });
});
