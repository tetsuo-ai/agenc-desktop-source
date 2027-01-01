const KEY = "agenc-desktop:pane-layout";

export function readPaneLayout(): { wide: boolean; split: number } {
  try {
    const { wide, split } = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
    return { wide: wide === true, split: typeof split === "number" && split >= 15 && split <= 85 ? split : 50 };
  } catch { return { wide: false, split: 50 }; }
}

export function savePaneLayout(wide: boolean, split: number): void {
  try { window.localStorage.setItem(KEY, JSON.stringify({ wide, split })); }
  catch { /* The layout still works in this window. */ }
}
