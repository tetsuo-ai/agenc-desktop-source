#!/usr/bin/env node
import { cp, mkdir, readFile, writeFile, chmod, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { copySnapApp } from './snap-payload.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw Error('The Snap Store package currently targets Linux x64.');
}
const output = resolve(root, 'dist/snap');
const project = join(output, 'project');
try { await access(project); throw Error('dist/snap/project already exists; move it aside before rebuilding.'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const builder = require('electron-builder');
await builder.build({
  projectDir: root,
  targets: builder.Platform.LINUX.createTarget(['dir'], builder.Arch.x64),
  publish: 'never',
  config: { extends: join(root, 'electron-builder.yml'), directories: { output }, publish: null },
});
await mkdir(join(project, 'payload/bin'), { recursive: true });
await mkdir(join(project, 'payload/share/applications'), { recursive: true });
await mkdir(join(project, 'snap/gui'), { recursive: true });
await mkdir(join(project, 'snap/local'), { recursive: true });
const electronVersion = require('electron/package.json').version;
if (!/^\d+\.\d+\.\d+$/.test(electronVersion)) throw Error('Expected a stable Electron version');
await writeFile(join(project, 'snap/local/electron-version'), electronVersion + '\n');
// Rebuild the Electron PTY against core24 instead of shipping a native addon
// compiled on a newer developer host (which can require a newer glibc).
const ptySource = join(project, 'snap/local/node-pty');
await mkdir(ptySource, { recursive: true });
for (const entry of ['binding.gyp', 'package.json', 'src', 'deps', 'node_modules/node-addon-api']) {
  await cp(join(root, 'node_modules/node-pty', entry), join(ptySource, entry), { recursive: true });
}
await copySnapApp(join(output, 'linux-unpacked'), join(project, 'payload/app'));
await cp(join(root, 'packaging/snap/agenc'), join(project, 'payload/bin/agenc'));
await chmod(join(project, 'payload/bin/agenc'), 0o755);
await cp(join(root, 'packaging/snap/agenc.desktop'), join(project, 'payload/share/applications/agenc.desktop'));
await cp(join(root, 'packaging/snap/relocate.py'), join(project, 'snap/local/relocate.py'));
await cp(join(root, 'packaging/snap/electron-addon.gypi'), join(project, 'snap/local/electron-addon.gypi'));
await cp(join(root, 'build/icons/icon_512.png'), join(project, 'snap/gui/icon.png'));
const config = yaml.load(await readFile(join(root, 'packaging/snap/snapcraft.yaml'), 'utf8'));
config.version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
if (process.env.AGENC_ALLOW_NON_MAIN_BUILD === '1') config.version += '-test';
await writeFile(join(project, 'snap/snapcraft.yaml'), yaml.dump(config, { lineWidth: 100 }));
console.log(`Snapcraft project ready at ${project}. Build with snapcraft in a core24 build environment.`);
