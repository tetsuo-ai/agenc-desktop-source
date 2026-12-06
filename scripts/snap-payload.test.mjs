import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copySnapApp } from './snap-payload.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'agenc-snap-links-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'build with spaces');
  const output = join(root, 'payload');
  await mkdir(join(source, 'node_modules/.bin'), { recursive: true });
  await mkdir(join(source, 'node_modules/@example/tool/bin'), { recursive: true });
  await writeFile(join(source, 'node_modules/@example/tool/bin/tool'), 'fixture command');
  return { root, source, output, link: join(source, 'node_modules/.bin/tool') };
}

test('staged npm commands work after moving the payload and deleting the build tree', async t => {
  const { root, source, output, link } = await fixture(t);
  await symlink('../@example/tool/bin/tool', link);
  await copySnapApp(source, output);
  const installed = join(root, 'installed revision');
  await rename(output, installed);
  await rm(source, { recursive: true });
  const command = join(installed, 'node_modules/.bin/tool');
  assert.equal(await readlink(command), '../@example/tool/bin/tool');
  assert.equal(await readFile(command, 'utf8'), 'fixture command');
});

test('rejects absolute build-machine links', async t => {
  const { source, output, link } = await fixture(t);
  await symlink(join(source, 'node_modules/@example/tool/bin/tool'), link);
  await assert.rejects(copySnapApp(source, output), /Absolute Snap payload link/);
});

test('rejects relative links outside the package', async t => {
  const { root, source, output, link } = await fixture(t);
  await writeFile(join(root, 'outside'), 'host file');
  await symlink('../../../outside', link);
  await assert.rejects(copySnapApp(source, output), /External Snap payload link/);
});

test('rejects missing command targets', async t => {
  const { source, output, link } = await fixture(t);
  await symlink('../missing', link);
  await assert.rejects(copySnapApp(source, output), /Broken Snap payload link/);
});
