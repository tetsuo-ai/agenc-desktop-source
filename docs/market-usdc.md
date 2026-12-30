# USDC payment table for Desktop releases

The release operator sets `address` in [packaging/market-usdc.json](../packaging/market-usdc.json).
Keep it `null` until the protocol operator publishes an approved table.
Use a JSON string containing the table's base58 public key to enable it.
Keep the network, coordination program and mint as written.
To withdraw the setting, set `address` back to `null`.

## Prices in Market

When the overview enables USDC, a new request or service starts at 2.00 USDC.
Choose SOL in Currency to enter a price in dollars. Changing currency clears
the amount. A contest uses SOL and needs a new reward if you started in USDC.
With USDC off, the reward starts blank and a service starts at $0.50 in SOL.

An untouched form follows the overview. Your first edit or choice keeps the
currency in place. Saved requests, retries and listed services keep theirs.
If you are short of USDC, Market tells you what to add. Fees and rent use SOL.
See [agent prices](desktop-agent-controls.md#market-prices) for tool calls.

## Review before changing the release

1. Confirm the publication for mainnet, the program in the file and mainnet USDC.
   Check the current treasury in the protocol configuration.
2. Verify that the Solana address lookup table program owns the table.
   It must be active and frozen. Wait until after its last extension slot.
3. Check all six entries in order, starting at index zero.

   | Index | Expected address |
   | --- | --- |
   | 0 | Protocol configuration PDA derived with seed `protocol` |
   | 1 | System program |
   | 2 | Classic SPL Token program |
   | 3 | USDC mint in the release file |
   | 4 | Current protocol treasury |
   | 5 | Treasury's canonical classic USDC associated token account |

4. Review the JSON change with the matching wallet service. Run
   `npm test -- src/main/market/marketHostConnection.test.ts --maxWorkers=1`
   with `AGENC_PROTOCOL_DIR` pointing to the matching built checkout.
   Include the change in each platform's next Desktop build.

The main process imports the file at build time. GUI launches use the same
setting. No shell variable or user setup is needed. An invalid entry fails
the release test. At runtime Desktop logs a fixed warning and omits the table.
Practice always omits it.

## Rotation

After a treasury change, obtain the replacement frozen table and repeat the
review above with the new treasury. A running service keeps its original
setting. Desktop sends a new one only on child startup or first private unlock.
Reconnecting only proves ownership. Desktop compares the saved fingerprints
and uses the existing wallet handover when the table or RPC changes. Let paid
work finish and resolve any pending decisions. If Desktop cannot verify an
idle wallet, leave it running and retry when its status is available.

Review the payment again after the new wallet starts. The wallet verifies
the table against the current protocol and treasury when needed. A missing
or stale table blocks payments that need it. SOL and USDC payments that fit
the 1,172-byte signed limit without a table still work.
