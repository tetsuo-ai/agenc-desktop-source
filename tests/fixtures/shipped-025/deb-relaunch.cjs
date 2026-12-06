'use strict';
// AgenC relaunch helper: starts the updated AgenC once the old one has quit.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
let params = null;
function log(level, message) {
  if (params === null || typeof params.log !== 'string') return;
  const line = new Date().toISOString() + ' ' + level + ' relaunch helper: ' + String(message).replace(/\s+/g, ' ').slice(0, 2000) + '\n';
  try { fs.appendFileSync(params.log, line); } catch (error) { /* the log is best effort */ }
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function start(cwd) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(params.executable, params.argv, { env: params.env, cwd, detached: true, stdio: 'ignore' });
    } catch (error) { reject(error); return; }
    child.once('error', reject);
    child.once('spawn', () => { child.removeListener('error', reject); child.unref(); resolve(child.pid); });
  });
}
async function main() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  params = JSON.parse(input);
  process.stdout.write('ready\n');
  const deadline = Date.now() + params.waitExitMs;
  while (alive(params.pid)) {
    // Never a second copy next to one that did not quit.
    if (Date.now() > deadline) { log('warn', 'AgenC (pid ' + params.pid + ') did not quit; not starting ' + params.version); return 1; }
    await sleep(100);
  }
  let pid;
  try { pid = await start(params.cwd); } catch (error) {
    // A working directory removed since launch must not stop the relaunch.
    if (params.cwd === '/' || fs.existsSync(params.cwd)) throw error;
    pid = await start('/');
  }
  log('info', 'started AgenC ' + params.version + ' (pid ' + pid + ') with the arguments and environment it was opened with');
  return 0;
}
main().then((code) => { process.exitCode = code; }, (error) => {
  log('error', 'could not start AgenC ' + (params && params.version) + ': ' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
