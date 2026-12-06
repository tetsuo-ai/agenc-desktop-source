'use strict';
// AgenC relaunch helper: swaps a staged update into place after AgenC quits.
// Electron's Node reads .asar archives as folders; a bundle holds app.asar,
// and removing a bundle must see it as the file it is.
process.noAsar = true;
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

let params = null;

function log(level, message) {
  if (params === null || typeof params.log !== 'string') return;
  const line = new Date().toISOString() + ' ' + level + ' relaunch helper: ' + String(message).replace(/\s+/g, ' ').slice(0, 2000) + '\n';
  try { fs.appendFileSync(params.log, line); } catch (error) { /* the log is best effort */ }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
  return true;
}

function exists(target) {
  try { fs.lstatSync(target); return true; } catch (error) { return false; }
}

function remove(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch (error) {
    log('warn', 'could not remove ' + target + ': ' + error.message);
    return false;
  }
}

function removeEmptyStagingRoot() {
  const root = path.dirname(params.swapFile);
  if (!path.isAbsolute(root) || !path.basename(root).endsWith('-update.noindex')) return;
  try {
    if (!fs.lstatSync(root).isDirectory()) return;
    // Non-recursive: content or a substituted symlink must keep the root in place.
    fs.rmdirSync(root);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') {
      log('warn', 'could not remove empty staging folder ' + root + ': ' + error.message);
    }
  }
}

function writeRecord(file, value) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function readRecord(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return null; }
}

function startApp() {
  const executable = path.join(params.bundle, params.executable);
  const attempt = (cwd) => new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(executable, params.argv, { env: params.env, cwd, detached: true, stdio: 'ignore' });
    } catch (error) { reject(error); return; }
    child.once('error', reject);
    child.once('spawn', () => { child.removeListener('error', reject); resolve(child); });
  });
  // A working directory removed since launch must not stop the relaunch.
  return attempt(params.cwd).catch((error) => {
    if (params.cwd === '/' || exists(params.cwd)) throw error;
    log('warn', 'the launch folder ' + params.cwd + ' is gone; starting from /');
    return attempt('/');
  });
}

async function restore(reason) {
  log('error', reason + '; restoring AgenC ' + params.fromVersion);
  try {
    remove(params.failed);
    if (exists(params.bundle)) {
      fs.mkdirSync(path.dirname(params.failed), { recursive: true });
      fs.renameSync(params.bundle, params.failed);
    }
    fs.renameSync(params.previous, params.bundle);
  } catch (error) {
    log('error', 'could not put AgenC ' + params.fromVersion + ' back at ' + params.bundle + ': ' + error.message +
      '. The previous copy is at ' + params.previous);
    return 1;
  }
  try {
    writeRecord(params.rollbackFile, { failedVersion: params.toVersion, restoredVersion: params.fromVersion, reason, at: new Date().toISOString() });
  } catch (error) { log('warn', 'could not record the rollback: ' + error.message); }
  // The update is gone with the failed copy; nothing it staged is kept.
  for (const target of [params.failed, ...params.cleanup, params.swapFile, params.startedFile]) remove(target);
  removeEmptyStagingRoot();
  return relaunchPrevious();
}

async function relaunchPrevious() {
  try {
    const child = await startApp();
    child.unref();
    log('info', 'started AgenC ' + params.fromVersion + ' again (pid ' + child.pid + ')');
    return 1;
  } catch (error) {
    log('error', 'could not start AgenC ' + params.fromVersion + ' again: ' + error.message);
    return 1;
  }
}

async function readParameters() {
  process.stdin.setEncoding('utf8');
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.length > 1048576) throw new Error('the parameters are too large');
  }
  const value = JSON.parse(text);
  for (const key of ['bundle', 'staged', 'previous', 'failed', 'executable', 'cwd', 'fromVersion', 'toVersion',
    'swapFile', 'startedFile', 'rollbackFile', 'log']) {
    if (typeof value[key] !== 'string' || value[key].length === 0) throw new Error('missing parameter ' + key);
  }
  if (!Number.isInteger(value.pid) || value.pid <= 0) throw new Error('missing parameter pid');
  if (!Array.isArray(value.argv) || value.argv.some((entry) => typeof entry !== 'string')) throw new Error('missing parameter argv');
  if (value.env === null || typeof value.env !== 'object') throw new Error('missing parameter env');
  if (!Array.isArray(value.cleanup)) throw new Error('missing parameter cleanup');
  return value;
}

async function main() {
  params = await readParameters();
  if (!fs.lstatSync(path.dirname(params.swapFile)).isDirectory()) {
    throw new Error('the update staging folder is not a directory');
  }
  process.stdout.write('ready\n');
  log('info', 'waiting for AgenC ' + params.fromVersion + ' (pid ' + params.pid + ') to quit');
  if (!(await waitForExit(params.pid, params.waitExitMs))) {
    log('error', 'AgenC ' + params.fromVersion + ' did not quit; the update stays staged and nothing was changed');
    return 1;
  }
  if (!exists(params.staged)) {
    log('error', 'the staged update is missing at ' + params.staged + '; nothing was changed');
    return relaunchPrevious();
  }
  try {
    remove(params.previous);
    fs.mkdirSync(path.dirname(params.previous), { recursive: true });
    fs.renameSync(params.bundle, params.previous);
  } catch (error) {
    log('error', 'could not move AgenC ' + params.fromVersion + ' aside: ' + error.message + '; nothing was changed');
    return relaunchPrevious();
  }
  try {
    fs.renameSync(params.staged, params.bundle);
  } catch (error) {
    return restore('could not move AgenC ' + params.toVersion + ' into place (' + error.message + ')');
  }
  try {
    writeRecord(params.swapFile, { from: params.fromVersion, to: params.toVersion, bundle: params.bundle, at: new Date().toISOString() });
  } catch (error) {
    return restore('could not record the swap (' + error.message + ')');
  }
  log('info', 'moved AgenC ' + params.toVersion + ' into place at ' + params.bundle + '; starting it');
  let child;
  try {
    child = await startApp();
  } catch (error) {
    return restore('could not start AgenC ' + params.toVersion + ' (' + error.message + ')');
  }
  let exit = null;
  let exitedAt = 0;
  child.once('exit', (code, signal) => { exit = signal === null ? 'exit code ' + code : 'signal ' + signal; exitedAt = Date.now(); });
  log('info', 'started AgenC ' + params.toVersion + ' (pid ' + child.pid + '); waiting for it to report in');
  const deadline = Date.now() + params.confirmMs;
  const grace = Number.isInteger(params.graceMs) && params.graceMs >= 0 ? params.graceMs : 15000;
  while (Date.now() < deadline) {
    const started = readRecord(params.startedFile);
    // Any copy of the new version may report in: one the person opened at the
    // same moment takes the single-instance lock, and the one started here quits.
    if (started !== null && started.version === params.toVersion && Number.isInteger(started.pid)) {
      const removed = remove(params.previous);
      for (const target of [...params.cleanup, params.swapFile, params.startedFile]) remove(target);
      removeEmptyStagingRoot();
      child.unref();
      log('info', 'AgenC ' + params.toVersion + ' started (pid ' + started.pid + ' reported in); ' + (removed
        ? 'removed AgenC ' + params.fromVersion
        : 'AgenC ' + params.fromVersion + ' stays at ' + params.previous + ' until the next start'));
      return 0;
    }
    if (exit !== null && Date.now() - exitedAt >= grace) {
      return restore('AgenC ' + params.toVersion + ' quit before it finished starting (' + exit + ')');
    }
    await sleep(250);
  }
  child.unref();
  log('warn', 'AgenC ' + params.toVersion + ' is still starting; the previous copy stays at ' + params.previous + ' until it reports in');
  return 0;
}

main().then((code) => { process.exitCode = code; }, (error) => {
  log('error', 'the relaunch helper failed: ' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
