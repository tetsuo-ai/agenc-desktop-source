import { messagesTheme } from "../../../shared/messages.js";
import { applyInterfaceColors } from "../interfaceColors.js";

// Resolve IDs against the same built-in palette as Settings. Never bring the
// shell's styles, settings store or any conversation data across the boundary.
export function followMessagesTheme(root: HTMLElement): void {
  const update = () => {
    const [mode, id = "original", layout, material, cursor = "underline", wave = "aurora", intensity = "balanced"] = messagesTheme(root.dataset.messagesTheme).split(":");
    const dark = mode === "dark";
    root.dataset.palette = dark ? "dark" : "light";
    root.classList.toggle("theme-dark", dark);
    root.classList.toggle("theme-glass", material === "glass");
    root.classList.toggle("tl-look", layout === "look");
    root.dataset.caretStyle = cursor;
    root.dataset.whisperWave = wave;
    root.dataset.whisperIntensity = intensity;
    applyInterfaceColors(root, id, dark);
  };
  new MutationObserver(update).observe(root, { attributes: true, attributeFilter: ["data-messages-theme"] });
  update();
}
