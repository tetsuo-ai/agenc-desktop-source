/**
 * node-pty ships its prebuilt `spawn-helper` without the executable bit, so
 * every PTY spawn fails with "posix_spawnp failed" until it is set. Runs on
 * install so both `npm run dev` and electron-builder see a runnable helper.
 */

import { chmodSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const prebuilds = join(process.cwd(), "node_modules", "node-pty", "prebuilds");
if (existsSync(prebuilds)) {
  for (const entry of readdirSync(prebuilds)) {
    const helper = join(prebuilds, entry, "spawn-helper");
    if (!existsSync(helper)) continue;
    const mode = statSync(helper).mode;
    // 0o111: the three execute bits.
    if ((mode & 0o111) === 0o111) continue;
    chmodSync(helper, mode | 0o111);
    console.log(`[pty] made ${entry}/spawn-helper executable`);
  }
}
