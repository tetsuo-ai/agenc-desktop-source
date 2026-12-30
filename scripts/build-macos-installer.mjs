#!/usr/bin/env node
// Manual-download pipeline. Signed update builds retain their stricter preflight.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkInstallerMessages } from './check-installer-switches.mjs';

export function signingMode(env) {
  const identity = env.AGENC_MAC_SIGNING_IDENTITY?.trim();
  const profile = env.APPLE_KEYCHAIN_PROFILE?.trim();
  const otherCredentials = ['CSC_LINK', 'CSC_NAME', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER', 'APPLE_KEYCHAIN'];
  if (!identity && !profile && !otherCredentials.some(key => env[key]?.trim())) return { signed: false };
  if (!identity || !profile) throw new Error('Set AGENC_MAC_SIGNING_IDENTITY and APPLE_KEYCHAIN_PROFILE together; refusing an accidental ad-hoc release.');
  if (env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') throw new Error('Remove CSC_IDENTITY_AUTO_DISCOVERY=false for a signed build.');
  return { signed: true, identity, profile, keychain: env.APPLE_KEYCHAIN?.trim() };
}

export async function packageInstaller({ root, arch, mode, builder, run, checkMessages = checkInstallerMessages,
  testBuild = process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1" }) {
  if (!['arm64', 'x64'].includes(arch)) throw new Error('Expected --arch arm64|x64');
  const stage = mkdtempSync(join(root, 'dist/mac-installer-'));
  try {
    await builder.build({
      projectDir: root, publish: 'never',
      targets: builder.Platform.MAC.createTarget(['dir'], builder.Arch[arch]),
      config: {
        extends: join(root, 'electron-builder.yml'),
        directories: { output: stage }, publish: null,
        forceCodeSigning: mode.signed,
        mac: { identity: mode.signed ? mode.identity : null, notarize: false },
      },
    });
    const app = join(stage, arch === 'arm64' ? 'mac-arm64' : 'mac', 'AgenC.app');
    if (!mode.signed) {
      run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none',
        '--options', 'runtime', '--entitlements', join(root, 'build/entitlements.mac.plist'), app]);
    }
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    run(process.execPath, [join(root, 'scripts/stage-messages-helper.mjs'),
      join(app, 'Contents', 'Resources'), `darwin-${arch}`]);
    const notarize = (file) => {
      const result = JSON.parse(run('/usr/bin/xcrun', ['notarytool', 'submit', file,
        '--keychain-profile', mode.profile, ...(mode.keychain ? ['--keychain', mode.keychain] : []),
        '--wait', '--timeout', '30m', '--output-format', 'json']));
      if (result.status !== 'Accepted') throw new Error(`Notarization failed: ${result.status}; submission ${result.id}`);
    };
    const staple = (file) => {
      run('/usr/bin/xcrun', ['stapler', 'staple', file]);
      run('/usr/bin/xcrun', ['stapler', 'validate', file]);
    };
    if (mode.signed) {
      const signature = run('/usr/bin/codesign', ['-dvvv', app]);
      if (!signature.includes('Authority=Developer ID Application:')) throw new Error('Developer ID Application signature missing');
      const zip = join(stage, 'notarization.zip');
      run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
      notarize(zip);
      staple(app);
      run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', app]);
    }
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    const filename = `AgenC-${version}-${arch}${testBuild ? "-test" : ""}.dmg`;
    const dmg = join(stage, filename);
    run(process.execPath, [join(root, 'scripts/create-local-macos-dmg.mjs'), '--app', app, '--output', dmg]);
    if (mode.signed) {
      run('/usr/bin/codesign', ['--force', '--sign', mode.identity, '--timestamp', dmg]);
      notarize(dmg);
      staple(dmg);
      run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', dmg]);
    }
    await checkMessages(dmg, root, `darwin-${arch}`);
    // Publish the filename only after every required check succeeds.
    const { renameSync } = await import('node:fs');
    const output = join(root, 'dist', filename);
    renameSync(dmg, output);
    return output;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.platform !== 'darwin') throw new Error('macOS packaging requires macOS');
  if (process.argv.length !== 4 || process.argv[2] !== '--arch') throw new Error('Expected --arch arm64|x64');
  const root = resolve(import.meta.dirname, '..');
  const mode = signingMode(process.env);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(root, 'dist'), { recursive: true });
  console.log(mode.signed ? 'Developer ID + notarized installer' : 'AD-HOC installer: browser downloads require Privacy & Security > Open Anyway');
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 35 * 60_000, maxBuffer: 32 * 1024 * 1024 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} failed (${result.status})\n${result.stdout ?? ''}${result.stderr ?? ''}`);
    return args.includes('--output-format') ? result.stdout : `${result.stdout ?? ''}${result.stderr ?? ''}`;
  };
  const output = await packageInstaller({ root, arch: process.argv[3], mode, builder: await import('electron-builder'), run });
  console.log(`Installer ready: ${output}`);
}
