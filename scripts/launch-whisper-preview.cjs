const { app, BrowserWindow } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
// A separate Chromium profile is mandatory: never reuse the running app's lock.
const profile = mkdtempSync(join(tmpdir(), 'agenc-whisper-preview-'));
app.setPath('userData', profile);
app.setName('AgenC Whisper Preview');

app.whenReady().then(async () => {
  try {
    const window = new BrowserWindow({
      width: 1180, height: 820, minWidth: 720, minHeight: 560,
      title: 'AgenC · Whisper preview', backgroundColor: '#111213',
      icon: join(__dirname, '../build/icon.png'),
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    window.webContents.session.setPermissionCheckHandler(() => false);
    window.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      const url = new URL(request.url);
      const local = url.hostname === '127.0.0.1' && url.port === '5193' && ['http:', 'ws:'].includes(url.protocol);
      respond({ cancel: !local && !['data:', 'blob:'].includes(url.protocol) });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, target) => {
      if (new URL(target).origin !== 'http://127.0.0.1:5193') event.preventDefault();
    });
    window.webContents.on('page-title-updated', event => event.preventDefault());
    await window.loadURL('http://127.0.0.1:5193/whisper-preview.html?whisperPreview=1');
    await window.webContents.executeJavaScript(`(async () => {
      for (let i = 0; i < 100; i++) {
        const button = document.querySelector('.whisper-mode-toggle');
        if (button) { button.click(); return; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('Whisper preview did not render');
    })()`);
    console.log('AgenC Whisper preview running. Isolated profile:', profile);
    console.log('No native bridge, Core connection, microphone or external network access.');
    window.show();
  } catch (error) {
    console.error(error);
    app.quit();
  }
});
app.on('window-all-closed', () => app.quit());
