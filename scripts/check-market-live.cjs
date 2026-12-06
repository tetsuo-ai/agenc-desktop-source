// Launcher for the live Market check (scripts/market-live/main.ts).
// Start the preview first:  npm run dev:market-preview
// Then:                     npm run test:market-live
//
// Needs a built wallet in a sibling agenc-protocol checkout (or
// AGENC_WALLET_SERVICE pointing at one). Uses practice money only.
if (process.env.AGENC_MARKET_CHILD_ONLY === '1') {
  require('./market-live/child/main.cjs');
  return;
}
const { buildSync } = require('esbuild');
const { mkdtempSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');

const repo = resolve(__dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'agenc-market-live-build-'));
const preload = join(out, 'preload.cjs');
const main = join(out, 'main.cjs');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], logLevel: 'warning' };
buildSync({ ...common, entryPoints: [join(__dirname, 'market-live', 'preload.ts')], outfile: preload });
buildSync({ ...common, entryPoints: [join(__dirname, 'market-live', 'main.ts')], outfile: main,
  define: { __PRELOAD__: JSON.stringify(preload), __REPO__: JSON.stringify(repo) } });
require(main);
