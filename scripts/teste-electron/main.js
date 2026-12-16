// Teste do motor musical dentro do Electron (sem dispositivos, janela oculta): toca batidas sintéticas a 120 BPM
// num AudioContext, liga o motor (AudioWorklet) e grava o que ele entendeu em %TEMP%\alado-teste-musical.txt. Uso:
//   node_modules\electron\dist\electron.exe scripts\teste-electron
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const OUT = path.join(app.getPath('temp'), 'alado-teste-musical.txt');
fs.writeFileSync(OUT, '');
const log = m => { console.log(m); fs.appendFileSync(OUT, m + '\n'); };

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.webContents.on('console-message', (e, _lvl, m) => {
    const msg = typeof e?.message === 'string' ? e.message : String(m);
    log(msg);
    if (msg.startsWith('FIM')) app.exit(msg.includes('ERRO') ? 1 : 0);
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  setTimeout(() => { log('FIM tempo esgotado ERRO'); app.exit(1); }, 30000);
});
