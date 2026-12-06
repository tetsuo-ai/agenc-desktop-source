/**
 * A worker quote's net changes, one row per party (rt16-b 5: the Submit card's Details listed
 * "Net change for Job account" twice, $0.28 and -$0.50, for the job's two accounts). Rows the same
 * party name covers are added up; the addresses stay behind Details.
 */

import type { Money } from "../../../../vendor/agenc-wallet/types.js";

export interface NetChangeRow {
  readonly name: string;
  readonly accounts: readonly string[];
  readonly net: Money;
}

export function netChangeRows(balances: readonly { readonly account: string; readonly net: Money }[] | undefined, who: (address: string) => string): NetChangeRow[] {
  const rows: { name: string; accounts: string[]; lamports: bigint; cents: number | null }[] = [];
  for (const row of balances ?? []) {
    const name = who(row.account);
    const lamports = /^-?\d+$/u.test(row.net.lamports) ? BigInt(row.net.lamports) : 0n;
    const known = rows.find((one) => one.name === name);
    if (known === undefined) {
      rows.push({ name, accounts: [row.account], lamports, cents: row.net.usdCents });
      continue;
    }
    known.accounts.push(row.account);
    known.lamports += lamports;
    known.cents = known.cents === null || row.net.usdCents === null ? null : known.cents + row.net.usdCents;
  }
  return rows.map((row) => ({ name: row.name, accounts: row.accounts, net: { lamports: row.lamports.toString(), usdCents: row.cents } }));
}
