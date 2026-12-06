// Launcher for the job room download check (scripts/job-room-download/main.ts).
// On a Mac first:           npm run job-room:prepare
// Start the preview:        npm run dev:market-preview
// Then:                     AGENC_JOB_ROOM_FILES_FROM=<the pinned build's folder> npm run test:job-room-download
//
// It serves that folder's files on this computer as the release would and
// drives Settings > Market's download with the real host and downloader; on a
// Mac, with this Mac's own room check.
const { buildSync } = require('esbuild');
const { mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const out = mkdtempSync(join(tmpdir(), 'agenc-room-download-build-'));
const preload = join(out, 'preload.cjs');
const main = join(out, 'main.cjs');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], logLevel: 'warning' };
try {
  buildSync({ ...common, entryPoints: [join(__dirname, 'job-room-download', 'preload.ts')], outfile: preload });
  buildSync({ ...common, entryPoints: [join(__dirname, 'job-room-download', 'main.ts')], outfile: main,
    define: { __PRELOAD__: JSON.stringify(preload), __REPO_ROOT__: JSON.stringify(join(__dirname, '..')) } });
} catch (error) {
  // Said here and ended: an error left to Electron would wait on a dialog.
  console.error(`job room download check could not be built: ${error && error.message ? error.message : String(error)}`);
  process.exit(1);
}
require(main);
