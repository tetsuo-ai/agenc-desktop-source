// The ChatGPT plan's model for paid jobs, carried from the room's check before a claim to the claim's job.
//
// The check reads the plan's own catalog with the seller's login and takes the first of PLAN_MODELS the plan
// lists (`checkCodexPlan`). It keeps that name beside the paid agent's saved choice, for that login's generation,
// and the job reads it back: the job sends that model and no other, takes answers only from it, and spends its
// allowance at that model's rate. Only a name from PLAN_MODELS is ever kept or read.

import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tokenTag, validLoginVersion } from "../../../paidAgent.js";
import { isPlanModel, type PlanModel } from "./models.js";

const recordOf = (folder: string, version: string) => join(folder, ".paid-agent-plan-model." + version);

/** Keep the model the check chose for this login generation, in place of an earlier one. */
export function keepPlanModel(folder: string, version: string, model: PlanModel, token: string): void {
  if (!validLoginVersion(version) || !isPlanModel(model)) throw new Error("Invalid plan model.");
  const record = recordOf(folder, version);
  const temp = record + "." + randomUUID();
  try {
    writeFileSync(temp, tokenTag(folder, token, "codex-plan") + ":" + model, { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, record);
  } finally {
    rmSync(temp, { force: true });
  }
  if (process.platform === "win32") return;
  const fd = openSync(folder, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** The model the last check chose for this login generation, or null. Only a small regular file of this user's, never a link. */
export function keptPlanModel(folder: string, version: string, token: string): PlanModel | null {
  if (!validLoginVersion(version)) return null;
  try {
    const fd = openSync(recordOf(folder, version), constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(fd);
      const uid = process.getuid?.();
      if (!stat.isFile() || stat.size > 128 || (uid !== undefined && stat.uid !== uid)) return null;
      const record = readFileSync(fd, "utf8");
      const prefix = tokenTag(folder, token, "codex-plan") + ":";
      if (!record.startsWith(prefix)) return null;
      const model = record.slice(prefix.length);
      return isPlanModel(model) ? model : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
