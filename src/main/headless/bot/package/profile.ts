import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readCreated } from "../store/lines.js";

/** Only an unused home or one with exclusively Market chats may enter this edition.
 * Never remove an old decision, even if its owner has stopped the conversation. */
export function requireMarketProfile(home: string): void {
  const exists = (name: string) => !!lstatSync(join(home, name), { throwIfNoEntry: false });
  try {
    if (!exists("secret/messages.key") && !exists("money-reservations.started") && !exists("money-reservations.json")) {
      const root = join(home, "messages");
      const dir = lstatSync(root, { throwIfNoEntry: false });
      if (!dir || (dir.isDirectory() && readdirSync(root).every(name =>
        /^chat-[0-9a-f]{16}$/.test(name) && readCreated(join(root, name)) === "market"))) return;
    }
  } catch { /* An unreadable profile is not proof of an unused one. */ }
  throw new Error("This computer has a private test profile. Keep its current version and contact support.");
}
