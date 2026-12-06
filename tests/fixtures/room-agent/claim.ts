import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The same host files that the sandbox wallet supplies for an admitted round.
export function roomClaim(state: string, cents: number, budget = cents, executor = "claude-code") {
  const task = "11111111111111111111111111111111";
  const folder = join(state, "service-usage", task);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  writeFileSync(join(folder, "budget"), String(cents));
  writeFileSync(join(folder, id + ".reserve"), String(cents));
  const ledger = join(state, "model-spend", task + "-" + task);
  mkdirSync(ledger, {recursive:true, mode:0o700});
  const number = readdirSync(ledger).filter(name => /^[0-2]$/.test(name)).length;
  const round = join(ledger, String(number));
  if (!number) writeFileSync(join(ledger,"admission"),JSON.stringify({executor,budget}),{flag:"wx"});
  writeFileSync(round, String(cents), { flag:"wx", mode:0o600 });
  return { task, receipt: join(folder, id + ".receipt"), round };
}
