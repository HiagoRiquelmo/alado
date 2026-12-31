'use strict';
// Processo do papel de parede animado: roda separado do app (com a placa de vídeo ligada, para o vídeo não
// pesar no processador), uma janela por monitor pendurada atrás dos ícones. O app principal inicia este
// processo com --alado-wallpaper=<config em base64> e o encerra apagando o arquivo de controle
// (cfg.runFile) — um app Electron no Windows não tem entrada padrão utilizável. Também sai se o app cair.
// Pausa sozinho quando um jogo ou vídeo em tela cheia esconde a área de trabalho, mesmo com outra janela por cima.
const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const desktop = require('./desktop');
const { createI18n } = require('../common/i18n');

const arg = process.argv.find(a => a.startsWith('--alado-wallpaper='));
const cfg = JSON.parse(Buffer.from(arg.split('=')[1], 'base64').toString('utf8')); // { file, fit, pauseFullscreen, pauseMaximized }

// perfil próprio: não disputa a pasta (e o cache) com o app principal. Fica dentro da pasta de dados do app que o
// abriu (cfg.dataDir): uma cópia de teste com --profile não usa mais a pasta do Alado instalado.
app.setPath('userData', path.join(cfg.dataDir || app.getPath('userData'), 'papel-de-parede'));
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// O Chromium considera "escondida" a janela coberta por outra e descarta o que estava desenhado; ao voltar para a
// área de trabalho ela precisava redesenhar do zero (tela preta por um instante). A pausa aqui é feita por nós.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const wins = [];

// ajuste da imagem (esticar, girar, mover): o app grava em cfg.transformFile e as janelas aplicam na hora
const readTransform = () => { try { return fs.readFileSync(cfg.transformFile, 'utf8'); } catch { return ''; } };
let lastTransform = readTransform();
function checkTransform() {
  const tr = readTransform();
  if (!tr || tr === lastTransform) return;
  lastTransform = tr;
  try { const { run } = JSON.parse(tr); if (run && run !== path.basename(cfg.runFile)) return; } catch { return; } // é de outro processo, ou ainda está sendo gravado
  for (const w of wins) if (!w.isDestroyed()) w.webContents.send('transform', tr);
}
let cleaned = false;
let attachFails = 0;

function cleanup({ redraw = true } = {}) {
  if (cleaned) return;
  cleaned = true;
  for (const w of wins) if (!w.isDestroyed()) w.destroy();
  if (redraw) try { desktop.refreshWallpaper(); } catch {}
}

function create() {
  let failed = false; // conta uma falha por tentativa, não por monitor
  for (const d of screen.getAllDisplays()) {
    const w = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, show: false, skipTaskbar: true, resizable: false, focusable: false, hasShadow: false,
      backgroundColor: '#000000',
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, spellcheck: false,
        preload: path.join(__dirname, 'wallpaperPreload.js') }
    });
    w.loadFile(path.join(__dirname, 'wallpaper.html'), { query: { src: pathToFileURL(cfg.file).href, video: cfg.video ? '1' : '', fit: cfg.fit || 'cover', tr: readTransform() } });
    w.rect = screen.dipToScreenRect(null, d.bounds); // retângulo físico do monitor (pixels reais, com a escala do Windows)
    w.paused = false;
    w.shown = false;
    w.once('ready-to-show', () => {
      // entra escondida atrás do papel de parede do Windows e só sobe quando a página avisa que o primeiro
      // quadro está na tela (ipc 'ready'); se o aviso não vier em 6 s, sobe assim mesmo
      try { w.host = desktop.attach(w, w.rect, { hidden: true }); if (wins.every(x => x.host)) attachFails = 0; w.showInactive(); syncPause(); setTimeout(() => reveal(w), 6000); }
      catch (e) {
        // o Explorer está abrindo ou reiniciando e ainda não tem a camada dos ícones: espera por ele (até ~8 s)
        if (!failed) { failed = true; attachFails++; }
        if (attachFails < 10) return rebuild();
        process.stdout.write('erro ' + (e.i18n ? createI18n(cfg.lang).t(e.i18n) : e.message) + '\n'); cleanup(); app.exit(1); }
    });
    wins.push(w);
  }
}

// primeiro quadro pintado: a janela sobe para logo abaixo dos ícones. Com todas à vista, avisa o app ("pronto"),
// que só então fecha o papel de parede anterior (a troca acontece sem nenhum quadro vazio no meio).
function reveal(w) {
  if (cleaned || w.isDestroyed() || w.shown || !w.host) return;
  w.shown = true;
  try { desktop.place(w, w.rect, w.host); } catch {}
  if (wins.every(x => x.isDestroyed() || x.shown)) process.stdout.write('pronto\n');
}
ipcMain.on('ready', e => { const w = wins.find(x => !x.isDestroyed() && x.webContents === e.sender); if (w) reveal(w); });

// a cada 3 s: a janela continua inteira atrás dos ícones? (o Explorer reiniciado destrói a camada; a
// troca de resolução ou de escala muda o tamanho) — corrige no lugar ou recria tudo
function watchdog() {
  if (cleaned) return;
  if (wins.some(w => w.isDestroyed())) return rebuild();
  for (const w of wins) {
    if (!w.host || desktop.covers(w, w.rect)) continue;
    try { w.host = desktop.attach(w, w.rect, { hidden: !w.shown }); } catch { return rebuild(); }
  }
}

// a página confere quantos pixels recebeu (diagnóstico e rede de segurança): se não bate com o monitor, reposiciona
ipcMain.on('size', (e, s) => {
  const w = wins.find(x => !x.isDestroyed() && x.webContents === e.sender);
  if (!w?.host) return;
  if (Math.round(s.w) !== w.rect.width || Math.round(s.h) !== w.rect.height) desktop.place(w, w.rect, w.host, { hidden: !w.shown });
});

let rebuildTimer = null;
function rebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => { for (const w of wins.splice(0)) if (!w.isDestroyed()) w.destroy(); if (!cleaned) create(); }, 800);
}

// Monitor escondido por um jogo/vídeo em tela cheia (ou, se escolhido, por uma janela maximizada): a janela daquele
// monitor para de tocar e mantém o último quadro na tela — voltar para a área de trabalho é instantâneo.
function syncPause() {
  if (cleaned) return;
  const covered = cfg.pauseFullscreen ? desktop.coveredMonitors(wins.map(w => w.rect), cfg.pauseMaximized ? 'covered' : 'fullscreen') : new Set();
  wins.forEach((w, i) => {
    const want = covered.has(i);
    if (w.isDestroyed() || w.paused === want) return;
    w.paused = want;
    w.webContents.send('pause', want);
  });
}

app.whenReady().then(() => {
  create();
  // reage na hora à troca de janela (minimizar, Win+D, alt+tab, maximizar); a conferência a cada 5 s só cobre
  // algum evento perdido
  try { desktop.onForegroundChange(syncPause); } catch (e) { process.stdout.write('aviso ' + e.message + '\n'); }
  setInterval(syncPause, 5000);
  // monitor conectado/desconectado ou resolução/escala trocada: recria tudo (com uma pequena espera, os eventos vêm em rajada)
  screen.on('display-added', rebuild); screen.on('display-removed', rebuild); screen.on('display-metrics-changed', rebuild);
  setInterval(watchdog, 3000);
});

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
function checkRun() {
  let run = '';
  try { run = fs.readFileSync(cfg.runFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') run = null; } // arquivo apagado: sair
  if (run === null || !alive(cfg.parentPid)) { cleanup(); app.exit(0); }
  // troca de papel de parede: o novo já está na tela por cima deste; sai sem redesenhar o fundo do Windows
  if (run === 'handoff') { cleanup({ redraw: false }); try { fs.rmSync(cfg.runFile, { force: true }); } catch {} app.exit(0); }
}
// os dois arquivos ficam na pasta de dados: o Windows avisa quando algo muda nela. A conferência por tempo cobre um
// aviso perdido e o app principal que caiu sem apagar o arquivo.
const names = [cfg.runFile, cfg.transformFile].map(f => path.basename(f));
const check = () => { checkRun(); checkTransform(); };
try { fs.watch(path.dirname(cfg.runFile), (_, name) => { if (!name || names.includes(name)) check(); }).on('error', () => {}); } catch {}
setInterval(check, 2000);
app.on('window-all-closed', () => {});
app.on('before-quit', () => cleanup());
