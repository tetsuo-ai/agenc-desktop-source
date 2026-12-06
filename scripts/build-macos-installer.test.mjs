import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { signingMode, packageInstaller } from './build-macos-installer.mjs';

test('only a completely unconfigured environment permits ad-hoc fallback', () => {
  assert.deepEqual(signingMode({}), { signed: false });
  for (const env of [{ AGENC_MAC_SIGNING_IDENTITY: 'test' }, { APPLE_KEYCHAIN_PROFILE: 'test' },
    { APPLE_API_KEY: 'test' }, { CSC_LINK: 'test' }, { APPLE_TEAM_ID: 'test' }]) {
    assert.throws(() => signingMode(env), /together/);
  }
  assert.equal(signingMode({ AGENC_MAC_SIGNING_IDENTITY: 'test', APPLE_KEYCHAIN_PROFILE: 'test' }).signed, true);
});

async function fixture(mode, status = 'Accepted', testBuild = false) {
  const root = mkdtempSync(join(tmpdir(), 'agenc-packaging-test-'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'package.json'), '{"version":"0.1.2"}');
  const calls = [];
  let config;
  const builder = { Platform: { MAC: { createTarget: () => 'dir' } }, Arch: { arm64: 3 },
    build: async (options) => { config = options.config; } };
  const run = (command, args) => {
    calls.push([command, args]);
    if (args[0] === '-dvvv') return 'Authority=Developer ID Application: test';
    if (args[0] === 'notarytool') return JSON.stringify({ status, id: 'test' });
    if (args[0]?.endsWith('create-local-macos-dmg.mjs')) writeFileSync(args.at(-1), 'test dmg');
    return '';
  };
  try {
    const result = await packageInstaller({ root, arch: 'arm64', mode, builder, run, testBuild });
    assert.ok(existsSync(result));
    return { calls, config, result };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('ad-hoc mode seals before DMG creation and never calls notarization', async () => {
  const { calls, config } = await fixture({ signed: false });
  assert.equal(config.mac.identity, null);
  assert.equal(config.forceCodeSigning, false);
  assert.ok(calls[0][1].includes('--sign'));
  assert.ok(calls[0][1].includes('-'));
  assert.equal(calls.some(([cmd]) => cmd.endsWith('xcrun')), false);
});

test('signed mode requires accepted app and DMG submissions, staples both and assesses', async () => {
  const { calls, config } = await fixture({ signed: true, identity: 'test', profile: 'test' });
  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.mac.notarize, false);
  const submit = calls.filter(([, args]) => args[0] === 'notarytool');
  assert.equal(submit.length, 2);
  assert.ok(submit[0][1][2].endsWith('.zip'));
  assert.ok(submit[1][1][2].endsWith('.dmg'));
  assert.equal(calls.filter(([, args]) => args[0] === 'stapler' && args[1] === 'validate').length, 2);
  assert.equal(calls.filter(([cmd]) => cmd.endsWith('spctl')).length, 2);
});

test('a rejected notarization stops packaging; no ad-hoc retry', async () => {
  await assert.rejects(fixture({ signed: true, identity: 'test', profile: 'test' }, 'Invalid'), /Notarization failed/);
});

test('a throwaway DMG cannot overwrite the release installer', async () => {
  const mode = { signed: false };
  assert.match((await fixture(mode)).result, /AgenC-0\.1\.2-arm64\.dmg$/);
  assert.match((await fixture(mode, 'Accepted', true)).result, /AgenC-0\.1\.2-arm64-test\.dmg$/);
});
