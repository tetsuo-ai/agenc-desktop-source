import fs from 'node:fs';
import path from 'node:path';
import { hostname } from 'node:os';
import { execFile, execFileSync, spawn } from 'node:child_process';

import { promisify } from 'node:util';

const runFile = promisify(execFile);
let params = null;
let incomingIdentity;
let previousIdentity;

function log(level, message) {
  if (params === null || typeof params.log !== 'string') return;
  const line = new Date().toISOString() + ' ' + level + ' relaunch helper: ' + String(message).replace(/\s+/g, ' ').slice(0, 2000) + '\n';
  try { fs.appendFileSync(params.log, line); } catch (error) { /* the log is best effort */ }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
  return true;
}

/**
 * Polls `quiet` until it is true or the wait is over. Returns whether it was true. One more check follows the
 * wait, so a launch that ended just at the deadline is not counted as busy.
 */
export async function waitUntilQuiet(quiet, { waitMs = 20_000, everyMs = 500, pause = sleep } = {}) {
  let waited = 0;
  while (!quiet()) {
    if (waited >= waitMs) return quiet();
    await pause(everyMs);
    waited += everyMs;
  }
  return true;
}

function exists(target) {
  try { fs.lstatSync(target); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

// A pathname can be occupied by another version during recovery. The device
// and directory inode identify the verified bundle across same-volume renames.
function identity(dir) {
  try {
    const stat = fs.lstatSync(dir, { bigint: true });
    if (!stat.isDirectory()) throw new Error('unexpected bundle directory: ' + dir);
    return String(stat.dev) + ':' + String(stat.ino);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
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

// A foreign, unreadable or malformed lock is busy. Electron can reclaim a
// local symlink left by a dead PID. The helper never unlinks Chromium locks.
export function lockOwner(profile) {
  let link;
  try { link = fs.readlinkSync(path.join(profile, 'SingletonLock')); }
  catch (error) { return error.code === 'ENOENT' ? 0 : -1; }
  const prefix = hostname() + '-';
  if (!link.startsWith(prefix) || !/^[1-9]\d*$/.test(link.slice(prefix.length))) return -1;
  const pid = Number(link.slice(prefix.length));
  if (!Number.isSafeInteger(pid) || pid > 0x7fffffff) return -1;
  return alive(pid) ? pid : 0;
}

export function bundleProcesses(inspector, paths, pid = 'all') {
  const output = execFileSync(inspector, [String(pid), ...paths], { encoding: 'utf8', timeout: 5000 }).trim();
  if (!output) return [];
  return output.split('\n').map(line => {
    if (!/^[1-9]\d*$/.test(line)) throw new Error('incomplete bundle process inspection');
    return Number(line);
  });
}

// Waits until no process runs from either bundle and the profile lock is free. The bound is a monotonic clock, not
// the number of rounds or the wall clock. A scan that fails is tried once more before the wait gives up.
async function settleBundles() {
  const deadline = performance.now() + settleMs();
  const busy = () => processes([params.bundle, params.staged]).length > 0 || lockOwner(params.profile) !== 0;
  let announced = false;
  for (;;) {
    let held;
    try { held = busy(); }
    catch (first) {
      await sleep(200);
      try { held = busy(); } catch (error) { return { quiet: false, error }; }
    }
    if (!held) return { quiet: true };
    if (!announced) {
      announced = true;
      const first = describeHolders();
      log('info', 'waiting up to ' + Math.round(settleMs() / 1000) + ' s for ' + first.holders.length + ' program(s) to quit: ' + holderText(first));
    }
    if (performance.now() >= deadline) return { quiet: false };
    await sleep(250);
  }
}

function settleMs() { return params.busyWaitMs ?? 30_000; }

function holderText({ holders, more }) {
  if (holders.length === 0) return 'nothing found';
  return holders.map(holder => 'pid ' + holder.pid + ' parent ' + holder.ppid + ' (' + holder.parent + ') runs ' + holder.executable).join('; ') +
    (more > 0 ? ' and ' + more + ' more' : '');
}

function processes(paths, pid) {
  return bundleProcesses(params.inspector, paths, pid);
}

const SAFE_TEXT = /[^A-Za-z0-9 ._()/-]/g;

// Only plain characters and a short length reach the log or held.json, whatever a program calls itself.
export function safeText(value, max = 64) {
  return String(value).replace(SAFE_TEXT, '').slice(0, max);
}

const DESCRIBE_HOLDERS = 5;
const DESCRIBE_MS = 4000;

// Each lookup gets what is left of the description's time, and none starts after it is spent.
function leftMs(until) { return Math.floor(until - performance.now()); }

// The kernel's own path for one process (the inspector's --path mode), or null. Never a command line or title.
function pathOf(pid, until) {
  if (leftMs(until) < 50) return null;
  try {
    const out = execFileSync(params.inspector, ['--path', String(pid)], { encoding: 'utf8', timeout: Math.min(2000, leftMs(until)) }).trim();
    return out.startsWith('/') ? out : null;
  } catch (error) { return null; }
}

function psField(field, pid, until) {
  if (leftMs(until) < 50) return null;
  try {
    return execFileSync(params.ps ?? '/bin/ps', ['-o', field + '=', '-p', String(pid)], { encoding: 'utf8', timeout: Math.min(2000, leftMs(until)) }).trim();
  } catch (error) { return null; }
}

// The parent's pid of a process.
function ppidOf(pid, until) {
  const out = psField('ppid', pid, until);
  return out !== null && /^\d+$/.test(out) ? Number(out) : 0;
}

// A process's kernel accounting name (ucomm: at most 16 characters, no arguments, never argv[0]).
function nameOf(pid, until) {
  const out = psField('ucomm', pid, until);
  return out === null ? null : safeText(out) || null;
}

function bundleRoots() {
  const roots = [];
  for (const dir of [params.bundle, params.staged]) {
    roots.push(dir);
    try { roots.push(fs.realpathSync(dir)); } catch (error) { /* gone */ }
  }
  return roots;
}

function relativeToBundle(file) {
  for (const root of bundleRoots()) if (file.startsWith(root + '/')) return file.slice(root.length + 1);
  return null;
}

function describeHolder(pid, until) {
  const file = pathOf(pid, until);
  const relative = file === null ? null : relativeToBundle(file);
  const ppid = ppidOf(pid, until);
  // The parent's own name, asked for the parent's pid (the holder's name is not the parent's).
  const parentName = ppid > 0 ? nameOf(ppid, until) ?? 'unknown' : 'unknown';
  const parentFile = ppid > 1 ? pathOf(ppid, until) : null;
  // An agent: the bundle's own executable (the Market bridge) whose parent is neither launchd nor a program of the bundle.
  const agent = relative === params.executable && ppid > 1 && parentFile !== null && relativeToBundle(parentFile) === null;
  return { pid, ppid, executable: safeText(relative ?? (file === null ? 'unknown' : path.basename(file))) || 'unknown',
    parent: parentName, kind: agent ? 'agent' : 'other' };
}

// At most 5 holders are described, within about 4 s in all. The rest are counted. Never throws.
function describeHolders() {
  const until = performance.now() + DESCRIBE_MS;
  const holders = [];
  let more = 0;
  const add = (pid) => {
    if (holders.length < DESCRIBE_HOLDERS && leftMs(until) >= 50) holders.push(describeHolder(pid, until));
    else more += 1;
  };
  try { for (const pid of processes([params.bundle, params.staged])) add(pid); }
  catch (error) { log('warn', 'could not list the programs that held the update: ' + error.message); }
  try {
    const owner = lockOwner(params.profile);
    if (owner !== 0 && !holders.some(holder => holder.pid === owner)) {
      if (owner > 0) add(owner);
      else holders.push({ pid: 0, ppid: 0, executable: 'profile lock', parent: 'unknown', kind: 'other' });
    }
  } catch (error) { /* the lock is read again by the swap checks */ }
  return { holders, more };
}

function exchangeBundles(left, right) {
  execFileSync(params.inspector, ['--exchange', left, right], { timeout: 5000 });
}

function reportedOwner() {
  const started = readRecord(params.startedFile);
  if (identity(params.bundle) !== incomingIdentity || !started || started.version !== params.toVersion || !Number.isInteger(started.pid) ||
      started.pid <= 0 || lockOwner(params.profile) !== started.pid) return null;
  return processes([path.join(params.bundle, params.executable)], started.pid).includes(started.pid) &&
    lockOwner(params.profile) === started.pid ? started.pid : null;
}

// Close obsolete backup paths across the final cleanup scan. File
// descriptors follow the directories through renames and restore the modes.
function withClosedBackups(paths, action) {
  const opened = [];
  try {
    for (const dir of paths) {
      let stat;
      try { stat = fs.lstatSync(dir); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (!stat.isDirectory()) throw new Error('unexpected bundle directory: ' + dir);
      const fd = fs.openSync(dir, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      const mode = fs.fstatSync(fd).mode & 0o7777;
      opened.push({ fd, mode });
      fs.fchmodSync(fd, mode & ~0o111);
      // An ACL can grant search independently of the mode bits.
      try { fs.accessSync(dir, fs.constants.X_OK); }
      catch (error) { if (error.code === 'EACCES') continue; throw error; }
      throw new Error('could not block launches from ' + dir);
    }
    return action();
  } finally {
    let failure;
    for (const { fd, mode } of opened.reverse()) {
      try { fs.fchmodSync(fd, mode); } catch (error) { failure = error; }
      try { fs.closeSync(fd); } catch (error) { failure = error; }
    }
    if (failure) throw failure;
  }
}

// Detach obsolete directories under a private name before recursive removal.
// Another launch at their old paths can no longer race the removal.
export async function retireBackups(root, inspector) {
  const dirs = ['previous', 'failed', 'staged'].map(name => path.join(root, name));
  if (bundleProcesses(inspector, dirs).length) return false;
  const trash = fs.mkdtempSync(path.join(root, 'cleanup-'));
  try {
    return withClosedBackups(dirs, () => {
      if (bundleProcesses(inspector, dirs).length) return false;
      for (const dir of dirs) if (exists(dir)) fs.renameSync(dir, path.join(trash, path.basename(dir)));
      return true;
    });
  } finally {
    // The main process also calls this. Its Electron fs treats app.asar as a directory.
    await runFile('/bin/rm', ['-rf', '--', trash]);
  }
}

async function cleanupSwap() {
  const root = path.dirname(params.swapFile);
  if (!await retireBackups(root, params.inspector)) return false;
  for (const file of [...params.cleanup, params.swapFile, params.startedFile]) remove(file);
  return true;
}

async function finishUpdate(pid) {
  const cleaned = await cleanupSwap();
  log('info', 'AgenC ' + params.toVersion + ' started (pid ' + pid + ' reported in); ' +
    (cleaned ? 'removed AgenC ' + params.fromVersion : 'a running copy still needs the backup'));
  return 0;
}

async function restore(reason) {
  const root = path.dirname(params.swapFile);
  const slots = [params.bundle, params.staged, params.failed];
  const watched = [params.bundle, path.join(root, 'staged'), path.join(root, 'failed'), params.previous];
  const incoming = () => slots.filter(dir => identity(dir) === incomingIdentity);
  const deadline = Date.now() + params.waitExitMs;
  const swap = readRecord(params.swapFile);
  if (swap?.helperPid !== process.pid) throw new Error('the swap owner changed');
  // Publish intent before scanning. A launch that already passed the startup
  // gate has an executable in the scan. Later launches see the gate.
  writeRecord(params.swapFile, { ...swap, phase: 'rollingBack' });
  const signalled = new Map();
  do {
    const winner = reportedOwner();
    if (winner !== null && !signalled.has(winner)) return finishUpdate(winner);
    const paths = incoming();
    const pids = paths.length ? processes(paths) : [];
    for (const pid of pids) {
      // An installed copy can still be between acquiring its lock and reporting it.
      if (identity(params.bundle) === incomingIdentity && processes([params.bundle], pid).includes(pid)) continue;
      const first = signalled.get(pid);
      if (first !== undefined && Date.now() - first < params.graceMs) continue;
      // Inspect the current executable again even for a previously seen PID.
      const lateWinner = reportedOwner();
      if (lateWinner !== null && !signalled.has(lateWinner)) return finishUpdate(lateWinner);
      const current = incoming();
      if (!current.length || !processes(current, pid).includes(pid)) continue;
      const signal = first === undefined ? 'SIGTERM' : 'SIGKILL';
      try { process.kill(pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      log('info', 'sent ' + signal + ' to incoming bundle pid ' + pid);
      signalled.set(pid, Date.now());
    }
    if (!pids.length && lockOwner(params.profile) === 0 && !processes(watched).length) {
      const installed = identity(params.bundle);
      if ((installed !== null && installed !== incomingIdentity) || identity(params.previous) !== previousIdentity) {
        throw new Error('a bundle changed during the swap. Both copies were kept.');
      }
      if (!processes(watched).length && lockOwner(params.profile) === 0) {
        log('error', reason + '; restoring AgenC ' + params.fromVersion);
        if (installed === null) fs.renameSync(params.previous, params.bundle);
        else exchangeBundles(params.previous, params.bundle);
        // A launch from a version without the gate may have won inside the exchange.
        // Look up its executable at its new slot before starting or deleting anything.
        const owner = lockOwner(params.profile);
        if (installed && identity(params.previous) === incomingIdentity && processes([params.previous]).length) {
          const incomingOwns = owner > 0 && processes([path.join(params.previous, params.executable)], owner).includes(owner) &&
            lockOwner(params.profile) === owner;
          if (!incomingOwns && (owner !== 0 || processes([params.bundle]).length)) break;
          exchangeBundles(params.previous, params.bundle);
          writeRecord(params.swapFile, swap);
          const winner = reportedOwner();
          if (winner !== null) return finishUpdate(winner);
          log('warn', 'an incoming launch is still starting. Both copies were kept.');
          return 1;
        }
        if (identity(params.bundle) !== previousIdentity) break;
        const previousOwns = owner > 0 && processes([path.join(params.bundle, params.executable)], owner).includes(owner) &&
          lockOwner(params.profile) === owner;
        if (owner !== 0 && !previousOwns) break;
        writeRecord(params.swapFile, { ...swap, phase: 'restored' });
        return relaunchPrevious(reason, previousOwns);
      }
    }
    await sleep(100);
  } while (Date.now() < deadline);
  log('warn', 'restore deferred. A bundle is in use or the profile lock is still held. Both copies were kept.');
  return 1;
}

async function relaunchPrevious(rollbackReason, alreadyRunning = false) {
  try {
    if (!alreadyRunning) {
      const child = await startApp();
      child.unref();
    }
    const deadline = Date.now() + params.confirmMs;
    do {
      const owner = lockOwner(params.profile);
      if (owner > 0 && processes([path.join(params.bundle, params.executable)], owner).includes(owner) && lockOwner(params.profile) === owner) {
        if (rollbackReason) {
          writeRecord(params.rollbackFile, { failedVersion: params.toVersion, restoredVersion: params.fromVersion,
            reason: rollbackReason, at: new Date().toISOString() });
          await cleanupSwap();
        }
        log('info', 'confirmed AgenC ' + params.fromVersion + ' started again (lock owner pid ' + owner + ')');
        return 1;
      }
      await sleep(100);
    } while (Date.now() < deadline);
    log('error', 'could not confirm the restored app acquired the profile lock');
  } catch (error) { log('error', 'could not start AgenC ' + params.fromVersion + ' again: ' + error.message); }
  return 1;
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
    'swapFile', 'startedFile', 'rollbackFile', 'log', 'profile', 'inspector', 'tools', 'requirement']) {
    if (typeof value[key] !== 'string' || value[key].length === 0) throw new Error('missing parameter ' + key);
  }
  if (!Number.isInteger(value.pid) || value.pid <= 0) throw new Error('missing parameter pid');
  if (!Array.isArray(value.argv) || value.argv.some((entry) => typeof entry !== 'string')) throw new Error('missing parameter argv');
  if (value.env === null || typeof value.env !== 'object') throw new Error('missing parameter env');
  for (const key of ['waitExitMs', 'confirmMs', 'graceMs']) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) throw new Error('invalid timeout ' + key);
  }
  if (value.busyWaitMs !== undefined && (!Number.isSafeInteger(value.busyWaitMs) || value.busyWaitMs < 0)) throw new Error('invalid timeout busyWaitMs');
  for (const key of ['ps', 'heldFile']) {
    if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length === 0)) throw new Error('invalid parameter ' + key);
  }
  if (!Array.isArray(value.cleanup)) throw new Error('missing parameter cleanup');
  return value;
}

async function main() {
  params = await readParameters();
  if (!fs.lstatSync(path.dirname(params.swapFile)).isDirectory()) {
    throw new Error('the update staging folder is not a directory');
  }
  // Surface an unavailable kernel inspection tool while the current GUI is still open.
  processes([params.bundle, params.staged]);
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
  const candidate = path.join(params.tools, path.basename(params.bundle));
  try {
    const stagedIdentity = identity(params.staged);
    previousIdentity = identity(params.bundle);
    if (!stagedIdentity || !previousIdentity || exists(params.previous)) throw new Error('the bundle slots changed');
    // A program from the bundle can still be exiting when the app is gone (the wallet, Core, an agent's bridge).
    // Wait for it before giving up. The checks after this wait stay as they were.
    const settled = await settleBundles();
    if (!settled.quiet) {
      const described = describeHolders();
      const kinds = settled.error ? ['unknown'] : [...new Set(described.holders.map(holder => holder.kind))];
      if (settled.error) {
        log('warn', 'could not check which programs still use AgenC (' + safeText(settled.error.message, 120) + '); the update stays staged. Known: ' + holderText(described));
      } else {
        log('warn', 'a bundle or the profile is still in use after ' + Math.round(settleMs() / 1000) + ' s; the update stays staged. Held by: ' + holderText(described));
      }
      try {
        writeRecord(params.heldFile ?? path.join(path.dirname(params.swapFile), 'held.json'),
          { version: params.toVersion, from: params.fromVersion, kinds, holders: described.holders, more: described.more, at: new Date().toISOString() });
      } catch (error) { log('warn', 'could not write the held record: ' + error.message); }
      return relaunchPrevious();
    }
    // Copy first so a writer in staging cannot replace a checked pathname
    // or change its contents through an open descriptor after verification.
    await runFile('/usr/bin/ditto', [params.staged, candidate], { timeout: 15 * 60_000 });
    incomingIdentity = identity(candidate);
    if (!incomingIdentity) throw new Error('the activation copy is missing');
    await runFile('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures',
      '-R=' + params.requirement, candidate], { timeout: 10 * 60_000 });
    fs.mkdirSync(path.dirname(params.previous), { recursive: true });
    const watched = [params.bundle, params.staged, candidate];
    // A second launch that starts during the swap is waited for, then checked once more, before giving up.
    if (!(await waitUntilQuiet(() => processes(watched).length === 0 && lockOwner(params.profile) === 0))) {
      throw new Error('a second launch is in progress');
    }
    if (identity(candidate) !== incomingIdentity || identity(params.staged) !== stagedIdentity ||
        identity(params.bundle) !== previousIdentity) throw new Error('the bundles changed');
    // Launch Services can open the installed copy immediately after the exchange.
    writeRecord(params.swapFile, { from: params.fromVersion, to: params.toVersion, bundle: params.bundle,
      helperPid: process.pid, profile: params.profile, at: new Date().toISOString() });
    exchangeBundles(candidate, params.bundle);
    fs.renameSync(candidate, params.previous);
  } catch (error) {
    if (previousIdentity && identity(candidate) === previousIdentity && identity(params.bundle) === incomingIdentity) {
      // The exchange succeeded but parking the backup failed. Keep the old copy for rollback.
      params.previous = candidate;
      return restore('could not keep the previous bundle (' + error.message + ')');
    }
    if (readRecord(params.swapFile)?.helperPid === process.pid) remove(params.swapFile);
    log('error', 'could not swap bundles: ' + error.message);
    return relaunchPrevious();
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
  const grace = params.graceMs;
  while (Date.now() < deadline) {
    const winner = reportedOwner();
    if (winner !== null) { child.unref(); return finishUpdate(winner); }
    if (exit !== null && exit !== 'exit code 0' && Date.now() - exitedAt >= grace) {
      return restore('AgenC ' + params.toVersion + ' quit before it finished starting (' + exit + ')');
    }
    await sleep(250);
  }
  child.unref();
  if (exit !== null) return restore('AgenC ' + params.toVersion + ' quit before it finished starting (' + exit + ')');
  log('warn', 'AgenC ' + params.toVersion + ' is still starting; the previous copy stays at ' + params.previous + ' until it reports in');
  return 0;
}

export async function runRelaunchHelper() {
  try { process.exitCode = await main(); }
  catch (error) {
    log('error', 'the relaunch helper failed: ' + error.message);
    process.exitCode = 1;
  } finally {
    if (params?.tools) {
      const candidate = path.join(params.tools, path.basename(params.bundle));
      const parked = identity(candidate);
      // A backup that could not be parked is outside the protected cleanup scan.
      const keep = parked && (candidate === params.previous || parked === previousIdentity ||
        (parked === incomingIdentity && exists(params.swapFile)));
      if (!keep) remove(params.tools);
    }
    if (params) removeEmptyStagingRoot();
  }
}
