import { createContext } from "react";

export const ModifiedSend = createContext(false);

export function sendKeys(modified: boolean, platform: string): string[] {
  return modified ? [platform === "darwin" ? "Cmd" : "Ctrl", "Enter"] : ["Enter"];
}

export function sendsMessage(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">,
  modified: boolean, platform: string): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  if (!modified) return true;
  return !event.altKey && (platform === "darwin" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
}
