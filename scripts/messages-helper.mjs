// The candidate lives beside the private inputs. Never set an approval
// variable, change a source pin or replace an earlier candidate.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { helperManifest } from "./messages-pilot.ts";
import builder from "./messages-pilot-builder.cjs";

const root = resolve(import.meta.dirname, "..");
const [action, value, ...extra] = process.argv.slice(2);
if (extra.length) throw Error("Too many arguments.");
if (action === "pin") {
  const bytes = helperManifest(root, value ?? null);
  writeFileSync(join(root, "build/messages-pilot/helper.json"), bytes, { flag: "wx", mode: 0o600 });
} else if (action === "verify" && value) {
  builder.verify(root, resolve(value));
} else {
  throw Error("Expected pin [AppleTeamID] or verify <app>.");
}
