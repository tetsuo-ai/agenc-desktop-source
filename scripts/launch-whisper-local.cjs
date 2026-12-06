// Runs the real built Desktop against an explicitly supplied, isolated Core.
// No existing Desktop profile, credentials, daemon or session is reused.
const { app } = require('electron');
const { mkdtempSync, realpathSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, basename, isAbsolute, relative } = require('node:path');

const coreHome = process.env.AGENC_WHISPER_TEST_HOME;
const coreBinary = process.env.AGENC_WHISPER_TEST_BIN;
if (!coreHome || !coreBinary || !isAbsolute(coreHome) || !isAbsolute(coreBinary)) {
  throw new Error('Set AGENC_WHISPER_TEST_HOME and AGENC_WHISPER_TEST_BIN to the isolated Whisper Core installation.');
}
const home = realpathSync(coreHome);
const roots = [realpathSync(tmpdir()), realpathSync('/tmp')];
if (!basename(home).startsWith('agenc-whisper-') || !roots.some(root => {
  const part = relative(root, home);
  return part !== '' && !part.startsWith('..') && !isAbsolute(part);
}) || !statSync(home).isDirectory() || !statSync(join(home, 'daemon.sock')).isSocket()) {
  throw new Error('Whisper development requires an already-running Core in its own temporary home.');
}
const requestedProfile = process.env.AGENC_WHISPER_TEST_PROFILE;
const profile = realpathSync(requestedProfile || mkdtempSync(join(tmpdir(), 'agenc-whisper-native-profile-')));
if (!basename(profile).startsWith('agenc-whisper-native-profile-') || !roots.some(root => {
  const part = relative(root, profile);
  return part !== '' && !part.startsWith('..') && !isAbsolute(part);
}) || !statSync(profile).isDirectory() || (process.getuid && statSync(profile).uid !== process.getuid())
  || (statSync(profile).mode & 0o077) !== 0) {
  throw new Error('Only a private Whisper fixture profile can be reused.');
}
app.setPath('userData', profile);
// Desktop's workspace/trust legacy files use its Electron home. Confine those
// to this fixture profile too; do not alter the shell/system HOME variable.
app.setPath('home', profile);
app.setName('AgenC Whisper Local');
process.env.AGENC_HOME = home;
process.env.AGENC_BIN = realpathSync(coreBinary);
delete process.env.ELECTRON_RENDERER_URL;
// These are only the environment variables for this new development process.
// An existing user's provider configuration must never enter the test Core.
for (const key of Object.keys(process.env)) {
  if (/(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i.test(key) || /^AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)$/i.test(key)) delete process.env[key];
}
app.on('browser-window-created', (_event, window) => {
  window.webContents.on('page-title-updated', event => event.preventDefault());
  window.setTitle('AgenC · Whisper local');
});
console.log('Whisper local Desktop profile:', profile);
console.log('Isolated Core home:', home);
console.log('Microphone remains off. Activate Whisper yourself from New session or a conversation.');
require('../out/main/index.js');
