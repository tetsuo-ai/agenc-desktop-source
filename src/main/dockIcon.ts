export interface DockIconTarget {
  setIcon(icon: string): unknown;
}

export interface DockIconAppearanceSource {
  readonly shouldUseDarkColors: boolean;
  on(event: "updated", listener: () => void): unknown;
  removeListener(event: "updated", listener: () => void): unknown;
}

export function synchronizeDockIcon(options: {
  dock: DockIconTarget | undefined;
  appearance: DockIconAppearanceSource;
  darkIcon: string;
  lightIcon: string;
}): () => void {
  const { dock, appearance, darkIcon, lightIcon } = options;
  if (dock === undefined) return () => {};

  const update = (): void => {
    try {
      dock.setIcon(appearance.shouldUseDarkColors ? darkIcon : lightIcon);
    } catch {
      // A missing GUI session or an invalidated Dock during shutdown must not
      // surface as an uncaught EventEmitter exception from nativeTheme.
    }
  };

  update();
  appearance.on("updated", update);
  return () => appearance.removeListener("updated", update);
}
