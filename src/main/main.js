'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, utilityProcess, powerMonitor, nativeTheme, net, Tray, Menu, nativeImage, desktopCapturer, screen, globalShortcut, MessageChannelMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { Store } = require('./store');
const { EffectCatalog } = require('./effects');
const { listComponents } = require('./components');
const { Explore } = require('./explore');
const { RamSupport } = require('./ramSupport');
const { Library, EXTS: MEDIA_EXTS, scopeOf, accepts } = require('./library');
const { cleanTransform } = require('../common/transform.mjs');
const { VideoFit } = require('./videoFit');
const { createStarterMedia } = require('./starterMedia');
const { createWallpaperHost } = require('./wallpaperHost');
const { CoolerLcd, setTranslator: setLcdTranslator } = require('./coolerLcd');
const migrations = require('./migrations');
const { AppProfiles } = require('./appProfiles');
const { regValue, processNames, processTreeMemory, privateWorkingSet, trimWorkingSet } = require('../common/winsys');
const { helperPaths, parseHelperArgs } = require('../smbus/protocol');
const { createI18n, LANGS, normalize } = require('../common/i18n');
const { STATE_MESSAGES, UI_COMMANDS, WLED_MAX_LEDS } = require('../engine/protocol');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const helperMode = parseHelperArgs(process.argv, app.getPath('userData'));
if (helperMode) {
  app.disableHardwareAcceleration();
  const { dataDir, taskArgs, register, installDriver } = helperMode;
  // o auxiliar roda como Node puro (bem mais leve que uma instância completa do Electron);
  // este processo só o inicia (herdando o privilégio elevado) e sai.
  try {
    const opts = Buffer.from(JSON.stringify({ exe: process.execPath, taskArgs, register, installDriver })).toString('base64');
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'smbus', 'helperMain.js'), `--data-dir=${dataDir}`, `--opts=${opts}`], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, detached: true, stdio: 'ignore', windowsHide: true
    });
    child.unref();
    app.exit(0);
  } catch {
    app.on('window-all-closed', () => {});
    require('../smbus/helper').runHelper({ dataDir, exe: process.execPath, taskArgs, register, installDriver });
  }
  return;
}

// processo do papel de parede animado (iniciado pelo próprio app; tem a placa de vídeo ligada).
if (process.argv.some(a => a.startsWith('--alado-wallpaper='))) { require('../wallpaper/wallpaperMain'); return; }

// Chamado pelo desinstalador (build/installer.nsh): desfaz o que o app registrou no Windows e sai.
if (process.argv.includes('--uninstall')) {
  app.whenReady().then(async () => {
    const target = { path: process.execPath, args: ['--hidden'] };
    if (app.getLoginItemSettings(target).launchItems?.some(i => i.name === 'Alado')) app.setLoginItemSettings({ openAtLogin: false, name: 'Alado', ...target });
    await new RamSupport({ app, net, dataDir: app.getPath('userData') }).removeTask().catch(() => {});
    app.exit(0);
  });
  return;
}

// Chamado pelo instalador (build/installer.nsh): deixa o RGB das memórias pronto já na instalação — driver e
// módulos oficiais que vêm dentro do app, uma única permissão do Windows — e sai. Sem janela, sem motor.
if (process.argv.includes('--setup-ram')) {
  app.whenReady().then(async () => {
    const dataDir = app.getPath('userData');
    const log = msg => { try { fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true }); fs.appendFileSync(path.join(dataDir, 'logs', 'alado.log'), `[${new Date().toISOString()}] instalador: ${msg}\n`); } catch {} };
    try {
      const r = await new RamSupport({ app, net, dataDir }).preinstall(path.join(process.resourcesPath, 'pawnio'));
      // "Iniciar com o Windows" já vem ligado nos padrões; numa atualização vale o que a pessoa escolheu
      const s = new Store(dataDir); if (r.ok) s.set('ram.enabled', true); s.saveNow();
      log(r.ok ? 'RGB das memórias ativado' : `RGB das memórias não ativado: ${r.error}`);
    } catch (e) { log(`erro na ativação da RAM: ${e.message}`); }
    app.exit(0);
  });
  return;
}

// --profile=<pasta>: só para testes de desenvolvimento — dados e "Documentos" isolados (roda ao lado do app instalado)
const devProfile = process.argv.find(a => a.startsWith('--profile='))?.slice(10);
if (devProfile) { app.setPath('userData', path.join(devProfile, 'data')); app.setPath('documents', path.join(devProfile, 'docs')); }

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

const ROOT = path.join(__dirname, '..', '..');
// --no-hardware: só para testes de desenvolvimento (não carrega plugins de hardware, RAM, WLED nem placas de vídeo)
const NO_HW = process.argv.includes('--no-hardware');
const DATA = app.getPath('userData');

migrations.fromRgbStudio({ app, dataDir: DATA });
// compatibilidade: cópia única dos dados da época em que o app se chamava Hydraflow (até a 26.12.5)
if (!devProfile) migrations.fromHydraflow({ app, dataDir: DATA }); // testes com --profile não copiam os dados reais
const store = new Store(DATA);
// GPU desligada por padrão: a interface e os efeitos 2D não precisam dela, e assim o app não ocupa
// a placa de vídeo nem a memória do processo de GPU (~80 MB). Religável em Ajustes (efeitos WebGL).
if (!store.get('app.gpu')) app.disableHardwareAcceleration();

// idioma do app (Ajustes): textos da bandeja, diálogos e mensagens que o principal manda para a janela
let i18n = createI18n(store.get('app.language'));
const t = (key, vars) => i18n.t(key, vars);
setLcdTranslator(t);

let win = null;
let tray = null;
let engine = null;
let catalog = null;
let explore = null;
let ram = null;
let cooler = null;
let quitting = false;
let systemInfo = {};
const engineCache = {};

app.on('second-instance', () => showWindow());

const USER = (() => {
  const make = base => {
    const dirs = { base, effects: path.join(base, 'Effects'), plugins: path.join(base, 'Plugins'), components: path.join(base, 'Components') };
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    return dirs;
  };
  try { return make(path.join(app.getPath('documents'), 'Alado')); }
  catch (e) { // Documentos protegida (Acesso controlado a pastas) ou numa unidade que não está ligada: o app abre assim mesmo
    console.error('Pasta Documentos indisponível, usando a pasta de dados:', e.message);
    return make(path.join(DATA, 'Documentos'));
  }
})();

// prioridade: plugins do usuário > pastas extras > plugins próprios incluídos no app
function pluginFolders() {
  if (NO_HW) return [path.join(ROOT, 'plugins', 'virtual')].filter(f => fs.existsSync(f));
  return [USER.plugins, ...store.get('pluginFolders'), path.join(ROOT, 'plugins')].filter(f => fs.existsSync(f));
}
function componentFolders() {
  return [USER.components, ...store.get('componentFolders'), path.join(ROOT, 'components')].filter(f => fs.existsSync(f));
}

// o que o motor precisa saber da configuração, por chave raiz do store: gravar uma delas avisa o motor (setConfig)
const engineConfig = {
  ram: () => ({ enabled: !NO_HW && !!store.get('ram.enabled'), connFile: helperPaths(DATA).connFile }),
  virtualDevices: () => !!store.get('virtualDevices'),
  wled: () => (NO_HW ? [] : store.get('wled')),
  pluginFolders
};
const engineConfigAll = () => Object.fromEntries(Object.entries(engineConfig).map(([k, f]) => [k, f()]));
/** RAM recém-ativada ou auxiliar de pé de novo: o motor conecta já, sem esperar a próxima varredura (5 s). */
const engineConnectRam = () => engineSend('config', { ram: engineConfig.ram() });

// O "Em destaque" do Descobrir muda a cada vez que o PC liga. Conta como ligação nova: o Windows ter ligado em
// outro horário (tempo ligado do sistema) ou o app ter aberto junto com o Windows (--hidden) — com a Inicialização
// Rápida do Windows, desligar e ligar não zera o tempo ligado, mas o app abre de novo com o Windows. Sorteia entre os
// efeitos ainda não instalados, nunca repetindo o destaque anterior (quando há outro para escolher).
let featuredPickedThisRun = false;
function pickFeatured(out) {
  const boot = Math.round((Date.now() - require('os').uptime() * 1000) / 60000); // minuto em que o Windows ligou
  const cands = out.items.filter(i => !i.installed).map(i => i.key);
  const saved = store.get('featured');
  const newBoot = typeof saved.boot !== 'number' || Math.abs(saved.boot - boot) > 2;
  const newLogin = process.argv.includes('--hidden') && !featuredPickedThisRun;
  let key = saved.key || null;
  if (newBoot || newLogin || !cands.includes(key)) {
    const pool = cands.length > 1 ? cands.filter(k => k !== saved.key) : cands;
    key = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    setConfig('featured', { boot, key });
  }
  featuredPickedThisRun = true;
  out.featuredKey = key;
  return out;
}

/** Grava no store e, se a chave interessa ao motor ou ao sistema, avisa quem precisa. Toda gravação passa por aqui. */
function setConfig(keyPath, value) {
  store.set(keyPath, value);
  const dev = keyPath.match(/^devices\.([^.]+)/);
  if (dev) engineSend('settings', { id: dev[1], settings: store.get(`devices.${dev[1]}`) });
  const root = keyPath.split('.')[0];
  if (root in engineConfig) engineSend('config', { [root]: engineConfig[root]() });
  if (root === 'app') { applyLoginItem(); applyLanguage(); }
  if (root === 'wallpaper') wallpaper.start();
  if (root === 'profiles' && !keyPath.startsWith('profiles.saved')) profiles?.refresh(); // a janela grava a lista inteira
  if (root === 'shortcuts') registerShortcuts();
}

// ---- captura de tela nativa (src/capture/dxgiCapture.js): só existe enquanto o Ambiente da Tela está ligado
let captureProc = null;

/**
 * Tira a janela do Alado da captura enquanto ela roda. Sem isso a prévia mostrava a própria janela dentro dela
 * (efeito túnel) e os LEDs pegavam o fundo escuro do app em vez do que está atrás dele.
 * No Windows o Electron chama SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE): a partir do Windows 10 2004 a
 * janela some de qualquer captura (Desktop Duplication, Graphics Capture, prints, gravadores) e quem está atrás dela
 * aparece no lugar. Desligado de novo ao parar, para os prints da pessoa voltarem a mostrar o Alado.
 */
function setCaptureExcluded(on) {
  // aplica sempre (a janela pode ter sido recriada com a captura já rodando); só o registro é por mudança
  try {
    if (win && !win.isDestroyed()) win.setContentProtection(!!on);
    if (on === captureExcluded) return;
    captureExcluded = on;
    console.log(`Captura de tela: janela do Alado ${on ? 'fora da captura (WDA_EXCLUDEFROMCAPTURE)' : 'visível para capturas de novo'}`);
  } catch (e) { console.warn(`Captura de tela: não deu para ${on ? 'tirar' : 'devolver'} a janela da captura: ${e.message}`); }
}
let captureExcluded = false;

/** Canal direto entre a janela e um processo auxiliar (motor ou captura): os quadros não passam por aqui. */
function linkDirect(proc, channel) {
  if (!proc || !win || win.isDestroyed()) return;
  const { port1, port2 } = new MessageChannelMain();
  proc.postMessage({ type: 'direct' }, [port1]);
  win.webContents.postMessage(channel, null, [port2]);
}

function startCapture(fps) {
  setCaptureExcluded(true);
  return new Promise(resolve => {
    if (!captureProc) {
      const p = captureProc = utilityProcess.fork(path.join(ROOT, 'src', 'capture', 'dxgiCapture.js'), [], { serviceName: 'Alado Captura', stdio: 'ignore' });
      // parar e ligar de novo em menos de 500 ms: o processo antigo sai depois que o novo já existe — esse não conta
      p.on('exit', () => { if (captureProc === p) { captureProc = null; setCaptureExcluded(false); toRenderer('screen:nativeStatus', { ok: false, error: t('main.captureStopped') }); } });
      p.on('message', m => {
        if (m.type === 'status') { toRenderer('screen:nativeStatus', m); p.pending?.(m); p.pending = null; }
      });
      linkDirect(p, 'direct:screen');
    }
    const timer = setTimeout(() => resolve({ ok: false, error: t('main.captureNoAnswer') }), 5000);
    // dois pedidos seguidos: a resposta do processo vale para os dois (o primeiro não pode cair no "sem resposta")
    const prev = captureProc.pending;
    captureProc.pending = m => { clearTimeout(timer); prev?.(m); resolve(m); };
    captureProc.postMessage({ type: 'start', fps, lang: i18n.lang });
  });
}
function stopCapture() { const p = captureProc; captureProc = null; setCaptureExcluded(false); if (p) { try { p.postMessage({ type: 'stop' }); } catch {} setTimeout(() => { try { p.kill(); } catch {} }, 500); } }

/** Resumo do Alado inteiro (Ajustes): processos do app pelo getAppMetrics, cada um medido como no Gerenciador de
 *  Tarefas (conjunto de trabalho privado); o papel de parede pela árvore de processos dele. Em MB. */
function appMemory() {
  const mb = b => Math.round(b / 1048576);
  const out = { window: 0, engine: 0, wallpaper: 0, other: 0 };
  for (const m of app.getAppMetrics()) {
    const bytes = privateWorkingSet(m.pid) ?? (m.memory?.privateBytes || 0) * 1024;
    const kind = m.type === 'Tab' ? 'window' : m.type === 'Utility' && m.name === 'Alado Engine' ? 'engine' : 'other';
    out[kind] += bytes;
  }
  const wp = wallpaper.pid() ? processTreeMemory(wallpaper.pid()) : null;
  out.wallpaper = wp || 0;
  const total = out.window + out.engine + out.wallpaper + out.other;
  return { window: mb(out.window), engine: mb(out.engine), wallpaper: wp === null ? null : mb(wp), other: mb(out.other), total: mb(total) };
}

// ---- biblioteca de mídia (src/main/library.js): imagens, GIFs e vídeos do papel de parede e do cooler
const library = new Library(DATA);
const videoFit = new VideoFit(library.dir);
const wallpaper = createWallpaperHost({ store, library, videoFit, screen, dataDir: DATA, t, lang: () => i18n.lang,
  send: toRenderer, spawnArgs: app.isPackaged ? [] : [app.getAppPath()] });

/** O que cada função está usando agora: { wallpaper: id|null, cooler: id|null } (id = item da biblioteca). */
function mediaUsage() {
  const w = store.get('wallpaper'), c = store.get('cooler');
  return { wallpaper: library.byPath(w.file)?.id || null, cooler: library.byPath(c.image)?.id || null,
    wallpaperOn: !!(w.enabled && w.file), coolerOn: c.enabled !== false && !!c.image };
}
// scope: prateleira pedida ('wallpaper' ou 'cooler'); cada aba só vê e conta os seus arquivos
const libraryPayload = scope => ({ items: library.list(scopeOf(scope)), totalBytes: library.totalBytes(scopeOf(scope)), usage: mediaUsage() });
/** Biblioteca de antes das prateleiras (2.0): vídeos e o papel de parede em uso ficam no Papel de Parede; a imagem
 *  do cooler e as demais imagens/GIFs (o que a tela do cooler consegue mostrar) vão para o Liquid Cooler. */
function assignLibraryScopes() {
  const u = mediaUsage();
  library.assignScopes(i => {
    const s = [];
    if (!accepts('cooler', i.ext) || i.id === u.wallpaper) s.push('wallpaper');
    if (accepts('cooler', i.ext) && (i.id === u.cooler || i.id !== u.wallpaper)) s.push('cooler');
    return s.length ? s : ['wallpaper'];
  });
}

// mídia que vem com o app e fica "para instalar" (src/main/starterMedia.js)
const starter = createStarterMedia({
  dir: app.isPackaged ? path.join(process.resourcesPath, 'biblioteca-inicial') : path.join(ROOT, 'build', 'biblioteca-inicial'),
  thumbDir: path.join(DATA, 'thumbs', 'biblioteca-inicial'),
  store, setConfig: (k, v) => setConfig(k, v), library, nativeImage, deleteFiles: app.isPackaged
});

let bootEffects = null;
function buildCatalog() {
  // ids das pastas extras não podem depender da posição na lista: favoritos, playlists e ajustes usam essas ids
  const extraKey = dir => 'extra-' + crypto.createHash('sha1').update(path.resolve(dir).toLowerCase()).digest('hex').slice(0, 8);
  catalog = new EffectCatalog([
    { key: 'builtin', dir: path.join(ROOT, 'effects'), removable: false },
    { key: 'user', dir: USER.effects, removable: true },
    ...store.get('effectFolders').map(dir => ({ key: extraKey(dir), dir, removable: false }))
  ], { thumbDir: path.join(DATA, 'thumbs'), userDir: USER.effects });
  const list = catalog.scan();
  // efeitos baixados do pacote que vem com o app: a janela mostra nome e descrição traduzidos (locales/*/extras.json)
  const extrasIds = new Map();
  for (const { file, extrasId } of explore?.installedExtras() || []) {
    const id = catalog.idForFile(file);
    if (id) extrasIds.set(id, extrasId);
  }
  for (const e of list) if (extrasIds.has(e.id)) e.extrasId = extrasIds.get(e.id);
  return list;
}

function toRenderer(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }

// placa-mãe e processador pelo registro (o mesmo que o Windows guarda do SMBIOS): ~30 ms, em vez de um PowerShell
// com CIM (~1 s) que a abertura do app esperava antes de mostrar a janela
async function loadSystemInfo() {
  if (process.platform !== 'win32') return {};
  const bios = 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS';
  const [motherboard, manufacturer, cpu] = await Promise.all([regValue(bios, 'BaseBoardProduct'), regValue(bios, 'BaseBoardManufacturer'),
    regValue('HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0', 'ProcessorNameString')]);
  return { motherboard: motherboard || 'Unknown', manufacturer: manufacturer || 'Unknown', cpu: cpu || '' };
}

// outros programas de RGB abertos (disputariam os mesmos dispositivos), com o nome como o Windows mostra
const CONFLICTS = { signalrgb: 'SignalRgb', icue: 'iCUE', lightingservice: 'LightingService', armourycrate: 'ArmouryCrate', openrgb: 'OpenRGB', ledkeeper2: 'MSI Mystic Light', asrpolychromergb: 'ASRock Polychrome' };
async function conflictingApps() {
  if (process.platform !== 'win32') return [];
  const running = await processNames();
  return Object.entries(CONFLICTS).filter(([k]) => running.includes(k)).map(([, name]) => name);
}

// motor que cai logo ao abrir (driver, plugin quebrado): reinicia esperando 1,5 s, 3 s, 6 s… até 1 min, em vez de
// ficar num laço de 1,5 s o dia inteiro; volta ao normal depois de 1 min funcionando
let engineFails = 0, engineStartedAt = 0;
function startEngine() {
  engineStartedAt = Date.now();
  // o app é empacotado sem .asar (package.json "asar": false), então o motor está sempre no caminho normal
  engine = utilityProcess.fork(path.join(ROOT, 'src', 'engine', 'engine.js'), [], { serviceName: 'Alado Engine', stdio: 'pipe' });
  engine.stdout?.on('data', d => console.log('[engine] ' + String(d).trimEnd()));
  engine.stderr?.on('data', d => console.error('[engine] ' + String(d).trimEnd()));
  engine.on('message', msg => {
    if (msg.type === 'stopped') engine.emit('stopped');
    // o plugin mudou parâmetros ao salvar no dispositivo (ex.: "Ao fechar o app" → "Gravado no dispositivo"): guarda
    // (a janela recebe a mesma mensagem e atualiza a cópia dela; o motor recebe os ajustes de volta, para recarregar igual)
    if (msg.type === 'deviceParams') for (const [k, v] of Object.entries(msg.payload.params || {})) setConfig(`devices.${msg.payload.id}.params.${k}`, v);
    // mensagens de estado (a última de cada tipo vale) ficam guardadas para uma interface que recarregue; eventos não
    if (STATE_MESSAGES.includes(msg.type)) engineCache[msg.type] = msg;
    if (msg.type === 'device' && engineCache.devices) {
      const list = engineCache.devices.payload;
      const i = list.findIndex(d => d.id === msg.payload.id);
      if (i >= 0) list[i] = msg.payload; else list.push(msg.payload);
    }
    toRenderer('engine', msg);
  });
  engine.on('exit', code => {
    toRenderer('engine', { type: 'error', payload: t('main.engineExited', { code }) });
    engine = null;
    engineFails = Date.now() - engineStartedAt > 60000 ? 0 : engineFails + 1;
    // o auxiliar da RAM sai sozinho se o motor demora a voltar
    if (!quitting) setTimeout(() => { startEngine(); resumeRam(); }, Math.min(60000, 1500 * 2 ** Math.max(0, engineFails - 1)));
  });
  linkDirect(engine, 'direct:engine');
  engine.postMessage({
    type: 'init',
    payload: {
      deviceSettings: store.get('devices'), systemInfo,
      cachePath: path.join(DATA, 'plugin-cache.json'), shutdownLog: path.join(DATA, 'shutdown-log.txt'),
      language: i18n.lang, noHardware: NO_HW, // --no-hardware: nem placas de vídeo
      ...engineConfigAll()
    }
  });
}

function engineSend(type, payload) { if (engine) engine.postMessage({ type, payload }); }

function stopEngine() {
  return new Promise(resolve => {
    if (!engine) return resolve();
    const timer = setTimeout(resolve, 2000);
    engine.once('stopped', () => { clearTimeout(timer); resolve(); });
    engineSend('shutdown', { suspending: false });
  });
}

// .ico com 16–256 px desenhados um a um (scripts/make-icon.js): o Windows escolhe o tamanho certo para a
// bandeja, a barra de tarefas e o Alt+Tab, em vez de encolher a imagem de 512 px (que ficava borrada).
function iconPath() { return path.join(ROOT, 'build', 'icon.ico'); }

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  if (tray) return;
  const img = fs.existsSync(iconPath()) ? nativeImage.createFromPath(iconPath()) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('Alado');
  trayMenu();
  tray.on('click', showWindow);
}
// O menu mostra o estado (pausado, desligado, brilho), que a janela informa ('tray:state'). Ele só é refeito
// quando esse estado ou o idioma muda, nunca por tempo.
let trayState = { paused: false, off: false, brightness: 100 };
function trayMenu() {
  if (!tray) return;
  const act = a => () => toRenderer('tray', a);
  const b = Math.round(trayState.brightness / 25) * 25;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('main.trayOpen'), click: showWindow },
    { type: 'separator' },
    { label: t('main.trayPrev'), click: act('prev'), enabled: !trayState.off },
    { label: t('main.trayNext'), click: act('next'), enabled: !trayState.off },
    { label: trayState.paused ? t('main.trayResume') : t('main.trayPauseOnly'), click: act('pause'), enabled: !trayState.off },
    { label: t('main.trayBrightness'), enabled: !trayState.off, submenu: [25, 50, 75, 100, 125].map(v =>
      ({ label: `${v}%`, type: 'radio', checked: b === v, click: act(`brightness:${v}`) })) },
    { label: trayState.off ? t('main.trayAllOn') : t('main.trayAllOff'), click: act('toggleOff') },
    { type: 'separator' },
    { label: t('main.trayQuit'), click: () => app.quit() }
  ]));
}
function setTrayState(s) {
  const next = { paused: !!s?.paused, off: !!s?.off, brightness: Math.max(0, Math.min(125, Number(s?.brightness) || 0)) };
  if (JSON.stringify(next) === JSON.stringify(trayState)) return;
  trayState = next;
  trayMenu();
}

// Atalhos globais (Ajustes; desligados por padrão). RegisterHotKey do Windows: sem polling; se outro programa já
// tem a combinação, o registro falha e a tela mostra "em uso". Não tenta de novo sozinho.
const SHORTCUT_ACTIONS = ['next', 'prev', 'brightUp', 'brightDown', 'allOff'];
let shortcutStatus = {};
function registerShortcuts() {
  globalShortcut.unregisterAll();
  const cfg = store.get('shortcuts') || {};
  const status = {};
  if (cfg.enabled) {
    const used = new Set();
    for (const a of SHORTCUT_ACTIONS) {
      const key = String(cfg.keys?.[a] || '').trim();
      if (!key) { status[a] = 'none'; continue; }
      if (used.has(key.toLowerCase())) { status[a] = 'duplicate'; continue; }
      used.add(key.toLowerCase());
      try { status[a] = globalShortcut.register(key, () => toRenderer('tray', a)) ? 'ok' : 'busy'; }
      catch { status[a] = 'invalid'; }
    }
  }
  shortcutStatus = status;
  toRenderer('shortcuts:status', status);
}

// Perfis por programa (src/main/appProfiles.js): o principal decide qual vale, a janela troca o efeito
let profiles = null;
function profileIcon(exe) {
  return app.getFileIcon(exe, { size: 'normal' }).then(img => img.isEmpty() ? null : img.toDataURL()).catch(() => null);
}

/** Idioma trocado em Ajustes: tudo que o principal mostra passa a sair no idioma novo, sem reiniciar. */
function applyLanguage() {
  const lang = store.get('app.language');
  if (lang === i18n.lang) return;
  i18n = createI18n(lang);
  trayMenu();
  engineSend('config', { language: i18n.lang });
}
const i18nPayload = () => ({ lang: i18n.lang, dict: i18n.dict, base: i18n.base, langs: LANGS });

function createWindow() {
  // "Seguir o Windows" (Ajustes) deixa o Chromium ler o tema do sistema (prefers-color-scheme na janela)
  nativeTheme.themeSource = store.get('ui.themeFollow') ? 'system' : 'dark';
  const startHidden = process.argv.includes('--hidden');
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 720, minHeight: 560, // cabe em meia tela (encaixe do Windows)
    backgroundColor: '#0b0f1a',
    title: 'Alado',
    icon: fs.existsSync(iconPath()) ? iconPath() : undefined,
    autoHideMenuBar: true,
    show: !startHidden,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false, // não há campo de texto que precise; evita carregar (e baixar) dicionários
      backgroundThrottling: false
    }
  });
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.hookWindowMessage(0x0219, onUsbChange); // WM_DEVICECHANGE: chega também com a janela escondida na bandeja
  win.on('hide', onHidden);
  win.on('minimize', onHidden);
  win.on('show', onShown);
  win.on('restore', onShown);
  win.on('blur', watchCover);
  win.on('focus', checkCover);
  // versículo novo na barra lateral sempre que a janela volta (minimizada ou na bandeja); ao abrir a janela já sorteia um
  win.on('show', () => toRenderer('window:verse'));
  win.webContents.on('did-finish-load', () => { linkDirect(engine, 'direct:engine'); linkDirect(captureProc, 'direct:screen'); });
  win.webContents.on('did-start-loading', () => wallpaper.watchMemory(false)); // janela recarregada: a aba pede de novo
  win.on('restore', () => toRenderer('window:verse'));
  if (startHidden) win.webContents.once('did-finish-load', onHidden);
  win.on('close', e => {
    e.preventDefault();
    if (quitting) return; // já está saindo: quem fecha a janela é o app.exit, depois de parar cooler e motor
    // fechar a janela mantém a iluminação rodando na bandeja; com isso desligado em Ajustes, fecha o app inteiro (o
    // efeito roda na janela: só o motor de pé deixaria os LEDs congelados)
    if (store.get('app.closeToTray')) win.hide(); else app.quit();
  });
  // Windows desligando ou saindo da conta: o 'before-quit' não acontece. Grava os ajustes e dá tempo aos plugins de
  // deixarem o aparelho no modo "Ao fechar o app".
  win.on('session-end', () => {
    quitting = true;
    try { store.saveNow(); } catch {}
    engineSend('shutdown', { suspending: false });
  });
}

// Aparelho ligado ou desligado: o Windows manda uma rajada de avisos. O motor procura quando ela assenta e de novo 2 s
// depois (há aparelho que aparece antes de responder).
let usbTimers = [];
function onUsbChange() {
  usbTimers.forEach(clearTimeout);
  usbTimers = [250, 2250].map(ms => setTimeout(() => engineSend('usbChanged', {}), ms));
}

// Escondida (bandeja) ou minimizada por um tempo: a interface desmonta a tela atual e
// devolvemos ao Windows a memória que ficou parada. O efeito e os dispositivos continuam rodando.
let bgTimer = null;
function onHidden() {
  clearTimeout(bgTimer);
  bgTimer = setTimeout(() => {
    toRenderer('window:background', true);
    bgTimer = setTimeout(trimMemory, 4000);
  }, 15000);
}
function onShown() {
  clearTimeout(bgTimer);
  bgTimer = null;
  toRenderer('window:background', false);
}

// Aberta, mas atrás de um jogo ou vídeo em tela cheia no mesmo monitor: ninguém vê a tela, então vale o mesmo que
// escondida. Confere uma vez por segundo, só enquanto a janela está visível e sem foco.
let coverTimer = null, covered = false;
function watchCover() { if (process.platform === 'win32') coverTimer ||= setInterval(checkCover, 1000); }
function checkCover() {
  const visible = win.isVisible() && !win.isMinimized();
  const now = visible && !win.isFocused() && behindFullscreen();
  if (!visible || win.isFocused()) { clearInterval(coverTimer); coverTimer = null; }
  if (now === covered) return;
  covered = now;
  if (covered) onHidden(); else if (visible) onShown();
}
function behindFullscreen() {
  try {
    const b = win.getContentBounds(); // sem a moldura: maximizada, ela passa uns 8 px para o monitor ao lado
    const touched = screen.getAllDisplays().map(d => d.bounds)
      .filter(m => b.x < m.x + m.width && b.x + b.width > m.x && b.y < m.y + m.height && b.y + b.height > m.y)
      .map(m => screen.dipToScreenRect(null, m));
    return touched.length > 0 && require('../wallpaper/desktop').coveredMonitors(touched, 'window').size === touched.length;
  } catch { return false; }
}

function trimMemory() {
  if (process.platform !== 'win32') return;
  const failed = app.getAppMetrics().filter(m => !trimWorkingSet(m.pid)).length;
  if (failed) console.warn(`trimMemory: ${failed} processo(s) não devolveram a memória`);
}

// Cópia de build (dist\win-unpacked) ou app sem empacotar: não é a instalação de verdade. Ela NUNCA registra a
// inicialização com o Windows — antes registrava, e no boot abria a cópia da pasta de build (recriada a cada
// "npm run dist", sem a tarefa da RAM), que ainda tomava a instância única do app instalado.
// A versão portátil roda de uma pasta temporária que some ao fechar: o Windows e o reinício abrem o .exe original.
const PORTABLE_EXE = process.env.PORTABLE_EXECUTABLE_FILE || null;
const isBuildCopy = () => !app.isPackaged || /[\\/]win-unpacked[\\/]/i.test(process.execPath);
let loginItemOn = null; // o que já foi registrado no Windows (mudar o idioma ou a GPU não registra de novo)
async function applyLoginItem() {
  if (isBuildCopy()) return;
  const on = !!store.get('app.startWithWindows');
  if (on === loginItemOn) return;
  const opening = loginItemOn === null;
  loginItemOn = on;
  // Compatibilidade (não renomear): entradas de inicialização com os nomes antigos saem sempre, para não sobrar
  // caminho velho — 'electron.app.Hydraflow' era o padrão do Electron, compartilhado por todas as cópias, e
  // 'Hydraflow' o nome do app até a 26.12.5.
  app.setLoginItemSettings({ openAtLogin: false, name: 'electron.app.Hydraflow' });
  app.setLoginItemSettings({ openAtLogin: false, name: 'Hydraflow' });
  const target = { path: PORTABLE_EXE || process.execPath, args: ['--hidden'] };
  if (opening && on) {
    // já registrado: não grava de novo, porque gravar religaria o que a pessoa desativou no Gerenciador de Tarefas.
    // A portátil também não toma o lugar do Alado instalado.
    if (app.getLoginItemSettings(target).launchItems?.some(i => i.name === 'Alado')) return;
    if (PORTABLE_EXE) { // o Electron só mostra as entradas deste .exe: a do instalado vem do registro
      const cmd = await regValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Alado') || '';
      const exe = cmd.match(/^"([^"]+)"|^(.+?\.exe)/i);
      if (loginItemOn !== on || (exe && fs.existsSync(exe[1] || exe[2]))) return; // (o ajuste pode ter mudado durante a leitura)
    }
  }
  app.setLoginItemSettings({ openAtLogin: on, name: 'Alado', ...target });
}

// ---- log em disco (logs/alado.log): o que o app e o motor disseram, para entender um boot que deu errado
// No máximo dois arquivos de ~512 KB: passou disso, o atual vira .1 (o app fica semanas aberto, conferir só ao abrir não basta)
const LOG_FILE = path.join(DATA, 'logs', 'alado.log'), LOG_MAX = 512 * 1024;
(function startFileLog() {
  let size = 0;
  try { fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true }); size = fs.statSync(LOG_FILE).size; } catch {}
  const write = (level, args) => {
    const text = args.map(a => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    const line = `[${new Date().toISOString()}] ${level} ${text}\n`;
    try {
      if (size > LOG_MAX) { size = 0; fs.renameSync(LOG_FILE, LOG_FILE + '.1'); }
      fs.appendFileSync(LOG_FILE, line);
      size += Buffer.byteLength(line);
    } catch {}
  };
  for (const level of ['log', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...a) => { orig(...a); write(level, a); };
  }
  console.log(`=== Alado ${app.getVersion()} iniciando (${process.argv.includes('--hidden') ? 'com o Windows' : 'aberto pela pessoa'}) — ${process.execPath}`);
})();

// ---- logo depois do boot o USB, o driver da RAM (PawnIO) e a captura de tela podem ainda não estar prontos:
// procura os dispositivos de novo algumas vezes e insiste no auxiliar da RAM por até 2 minutos
function bootRetries() {
  const atLogin = process.argv.includes('--hidden') || require('os').uptime() < 300;
  if (!atLogin) return;
  console.log('Início junto com o Windows: novas buscas de dispositivos em 10 s, 30 s e 60 s');
  for (const s of [10, 30, 60]) setTimeout(() => { if (!quitting) { console.log(`Busca de dispositivos (+${s} s)`); engineSend('rescan', {}); } }, s * 1000);
  let tries = 0;
  const ramTimer = setInterval(async () => {
    if (quitting || NO_HW || !store.get('ram.enabled') || ++tries > 12) { clearInterval(ramTimer); return; }
    if (await ram.helperAlive()) { clearInterval(ramTimer); return; }
    console.log(`Auxiliar da RAM ainda não respondeu: tentativa ${tries}`);
    resumeRam();
  }, 10000);
}


function registerIpc() {
  ipcMain.handle('i18n:get', () => i18nPayload());
  ipcMain.handle('i18n:set', (_, lang) => { setConfig('app.language', normalize(lang)); return i18nPayload(); });
  ipcMain.handle('store:get', () => store.get());
  ipcMain.on('store:set', (_, keyPath, value) => {
    setConfig(keyPath, value);
    if (keyPath === 'ui.themeFollow') nativeTheme.themeSource = value ? 'system' : 'dark';
  });

  // a primeira lista que a janela pede já foi lida na abertura: não varre o disco duas vezes
  ipcMain.handle('effects:list', () => { const list = bootEffects || buildCatalog(); bootEffects = null; return list; });
  ipcMain.handle('effects:read', (_, id) => catalog.read(id));
  ipcMain.handle('effects:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: t('main.importEffect'), properties: ['openFile', 'multiSelections'], filters: [{ name: t('main.effectsFilter'), extensions: ['html', 'htm'] }] });
    if (r.canceled) return { imported: [] };
    // efeito de terceiro entra pelo Descobrir: só vai para a biblioteca quando a pessoa instalar
    const imported = explore.keepLocal(r.filePaths);
    return { imported, repeated: r.filePaths.length - imported.length };
  });
  ipcMain.handle('effects:uninstall', (_, id) => {
    try {
      // desinstalar devolve ao Descobrir: o que veio de lá volta sozinho; o resto fica guardado entre os recebidos
      explore.forgetFile(catalog.remove(id, file => { if (!explore.tracks(file)) explore.keepLocal([file]); }));
    } catch (e) { return { ok: false, error: e.code === 'not-removable' ? t('main.notRemovable') : e.message }; }
    return { ok: true, list: buildCatalog() };
  });
  ipcMain.handle('effects:openFolder', () => shell.openPath(catalog.userDir));
  ipcMain.handle('effects:saveThumb', (_, id, dataUrl) => catalog.saveThumb(id, dataUrl));

  ipcMain.handle('explore:list', async (_, refresh) => pickFeatured(await explore.list(store.get('exploreSources'), !!refresh,
    { effectIdFor: file => catalog.idForFile(file), thumbFor: id => catalog.thumbUrl(id) })));
  ipcMain.handle('explore:read', (_, itemId) => explore.readEffect(itemId));
  ipcMain.handle('explore:install', async (_, itemId) => {
    const r = await explore.install(itemId, catalog.userDir);
    const list = buildCatalog();
    return { ...r, list, effectId: r.ok ? catalog.idForFile(r.file) : null };
  });
  // "Baixar todos": instala vários e relê a biblioteca uma vez só
  ipcMain.handle('explore:installMany', async (_, keys) => {
    const done = [], errors = [];
    for (const k of Array.isArray(keys) ? keys : []) {
      const r = await explore.install(k, catalog.userDir);
      if (r.ok) done.push({ key: k, file: r.file }); else errors.push(r.error);
    }
    const list = buildCatalog();
    return { installed: done.map(d => ({ key: d.key, effectId: catalog.idForFile(d.file) })), errors, list };
  });
  ipcMain.handle('explore:removeFromApp', (_, key) => explore.removeFromApp(key));
  ipcMain.handle('explore:restoreRemoved', () => explore.restoreRemoved());
  ipcMain.handle('explore:addSource', async (_, url) => {
    if (!/^https:\/\//i.test(url)) return { ok: false, error: t('discover.needHttps') };
    try { await explore.fetchIndex(url); } catch (e) { return { ok: false, error: e.message }; }
    const list = [...new Set([...store.get('exploreSources'), url])];
    setConfig('exploreSources', list);
    return { ok: true, sources: list };
  });
  ipcMain.handle('explore:removeSource', (_, url) => {
    const list = store.get('exploreSources').filter(u => u !== url);
    setConfig('exploreSources', list);
    return list;
  });

  ipcMain.handle('components:list', () => listComponents(componentFolders()));

  ipcMain.handle('ram:status', () => ram.status());
  ipcMain.handle('ram:enable', async () => {
    setConfig('ram.enabled', true);
    const r = await ram.enable();
    if (r.ok) engineConnectRam();
    return r;
  });
  ipcMain.handle('app:relaunch', () => { app.relaunch(PORTABLE_EXE ? { execPath: PORTABLE_EXE } : undefined); app.quit(); });
  // Watercooler com tela (src/main/coolerLcd.js, protocolo em docs/protocolo-tela-gamdias.md)
  const coolerOff = () => store.get('cooler.enabled') === false; // "Mostrar no cooler" desligado: nada reconecta a tela
  ipcMain.handle('cooler:status', () => cooler.status({ enabled: !coolerOff() }));
  ipcMain.handle('cooler:frame', (_, jpeg) => (coolerOff() ? false : cooler.frame(jpeg)));
  // tamanho da tela do cooler conectado ({ width, height }) ou null; procura no máximo a cada 15 s
  ipcMain.handle('cooler:ready', async () => { const c = !coolerOff() && await cooler.ensure(); return c ? { width: c.device.width, height: c.device.height } : null; });
  ipcMain.handle('cooler:imageData', () => fs.readFileSync(store.get('cooler.image')));
  // patch: { transform?, brightness?, fit?, enabled?, item? } — item: id de uma imagem da biblioteca;
  // transform: { sx, sy, rot, x, y } (esticar, girar e mover — regra em src/common/transform.mjs)
  /**
   * Ajuste (recorte) de cada imagem, guardado com ela na biblioteca. cfg: ajustes da aba, já com o arquivo novo;
   * before: os de antes da mudança; key: onde fica o arquivo ('image' no cooler, 'file' no papel de parede).
   */
  function applyCrop(cfg, before, key, scope, patch) {
    if (cfg[key] !== before[key]) {
      // a imagem que sai leva o ajuste dela (o de antes de o recorte ser guardado por imagem também)
      const old = library.byPath(before[key]);
      if (old && !old.crop?.[scope] && before.fit === 'cover') library.setCrop(old.id, scope, before.transform);
      cfg.fit = 'cover';
      cfg.transform = cleanTransform(library.byPath(cfg[key])?.crop?.[scope]);
    }
    if (!('transform' in patch)) return;
    cfg.transform = cleanTransform(patch.transform);
    const cur = library.byPath(cfg[key]);
    if (cur && cfg.fit === 'cover') library.setCrop(cur.id, scope, cfg.transform);
  }
  ipcMain.handle('cooler:set', (_, patch) => {
    const c = { ...store.get('cooler') };
    for (const k of ['brightness', 'fit', 'enabled']) if (k in patch) c[k] = patch[k];
    if ('item' in patch) {
      const it = library.get(patch.item);
      c.image = it && accepts('cooler', it.ext) ? library.fileOf(it) : null;
      if (c.image) library.touch(it.id, 'cooler'); // usada agora: vai para o começo da lista
    }
    applyCrop(c, store.get('cooler'), 'image', 'cooler', patch);
    setConfig('cooler', c);
    if ('brightness' in patch) cooler.setBrightness(c.brightness);
    if (patch.enabled === false) cooler.close();
    return c;
  });
  // controladoras WLED na rede: confere o endereço pela API JSON do próprio WLED (nome e quantidade de LEDs)
  ipcMain.handle('wled:probe', async (_, host) => {
    host = String(host || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!/^[\w.-]+(:\d+)?$/.test(host)) return { ok: false, error: t('main.badAddress') };
    try {
      const r = await net.fetch(`http://${host}/json/info`, { signal: AbortSignal.timeout(4000) });
      const info = await r.json();
      if (!info?.leds?.count) return { ok: false, error: t('main.notWled') };
      return { ok: true, host: host.split(':')[0], name: info.name || `WLED ${host}`, ledCount: info.leds.count, version: info.ver };
    } catch (e) { return { ok: false, error: e.name === 'SyntaxError' ? t('main.notWled') : t('main.wledNoAnswer') }; }
  });
  ipcMain.handle('wled:set', (_, list) => {
    const clean = (Array.isArray(list) ? list : []).filter(w => w?.host && w.ledCount > 0)
      .map(w => ({ host: String(w.host), name: String(w.name || ''), ledCount: Math.min(WLED_MAX_LEDS, w.ledCount | 0) }));
    setConfig('wled', clean);
    return clean;
  });
  ipcMain.handle('wallpaper:get', () => ({ ...store.get('wallpaper'), running: wallpaper.running() }));
  // a aba Papel de Parede abriu (true) ou fechou (false): só então a memória dele é medida, a cada 5 s
  ipcMain.on('wallpaper:watchMemory', (_, on) => wallpaper.watchMemory(!!on));
  ipcMain.handle('app:memory', () => appMemory());
  // patch: { enabled?, item?, fit?, transform?, pauseFullscreen?, pauseMaximized? } — item: id da biblioteca (escolher já liga)
  ipcMain.handle('wallpaper:set', (_, patch) => {
    const w = { ...store.get('wallpaper') };
    for (const k of ['enabled', 'fit', 'pauseFullscreen', 'pauseMaximized']) if (k in patch) w[k] = patch[k];
    if ('item' in patch) { const it = library.get(patch.item); w.file = it ? library.fileOf(it) : null; if (!it) w.enabled = false; else library.touch(it.id, 'wallpaper'); }
    // só o ajuste (esticar, girar, mover) mudou: o papel de parede que já toca aplica na hora, sem reiniciar
    applyCrop(w, store.get('wallpaper'), 'file', 'wallpaper', patch);
    if (Object.keys(patch).every(k => k === 'transform')) { store.set('wallpaper', w); wallpaper.writeTransform(w.transform); wallpaper.refit(); return { ...w, running: wallpaper.running() }; }
    setConfig('wallpaper', w);
    return { ...w, running: wallpaper.running() };
  });

  ipcMain.handle('library:list', (_, scope) => libraryPayload(scope));
  // o que a prateleira não aceita (vídeo no Liquid Cooler) volta em skipped
  const importResult = async (files, scope) => ({ ...await library.add(files, scope), ...libraryPayload(scope) });
  ipcMain.handle('library:import', async (_, scope) => {
    const exts = MEDIA_EXTS.filter(e => accepts(scopeOf(scope) || 'wallpaper', e)).map(e => e.slice(1));
    const r = await dialog.showOpenDialog(win, { title: t('main.mediaPick'), properties: ['openFile', 'multiSelections'], filters: [{ name: t('main.mediaFilter'), extensions: exts }] });
    return r.canceled ? { added: [], duplicates: [], skipped: [], ...libraryPayload(scope) } : importResult(r.filePaths, scope);
  });
  ipcMain.handle('library:importPaths', (_, files, scope) => importResult((Array.isArray(files) ? files : []).filter(f => typeof f === 'string'), scope));
  // passa um item para a outra prateleira (Papel de Parede <-> Liquid Cooler); vídeo não vai para o cooler
  ipcMain.handle('library:move', (_, id, from, to) => {
    const it = library.get(id);
    if (it && scopeOf(from) && library.setScope(id, to, true)) library.setScope(id, from, false);
    return libraryPayload(from);
  });
  // miniatura pelo Windows (o mesmo que o Explorer mostra): funciona para vídeo, GIF e imagem sem decodificar nada aqui
  ipcMain.handle('library:thumb', async (_, id) => {
    const it = library.get(id);
    if (!it) return null;
    try {
      const img = await nativeImage.createThumbnailFromPath(library.fileOf(it), { width: 320, height: 320 });
      return img.isEmpty() ? null : library.saveThumb(id, img.toDataURL());
    } catch { return null; }
  });
  ipcMain.handle('library:rename', (_, id, name, scope) => { library.rename(id, name); return libraryPayload(scope); });
  // excluir: se o arquivo está em uso (papel de parede ligado, tela do cooler) e force não veio, só avisa quem usa;
  // com force, desliga quem usa, espera soltar o arquivo e apaga
  // scope: excluir só desta prateleira; se o item também está na outra, o arquivo fica (só some desta aba)
  ipcMain.handle('library:remove', async (_, id, force, scope) => {
    const u = mediaUsage();
    const sc = scopeOf(scope);
    const it = library.get(id);
    const touches = s => !sc || sc === s;
    const users = [touches('wallpaper') && u.wallpaper === id && u.wallpaperOn && 'wallpaper', touches('cooler') && u.cooler === id && u.coolerOn && 'cooler'].filter(Boolean);
    if (users.length && !force) return { ok: false, inUse: users };
    if (touches('wallpaper') && u.wallpaper === id) { await wallpaper.stop(); setConfig('wallpaper', { ...store.get('wallpaper'), file: null, enabled: false }); }
    if (touches('cooler') && u.cooler === id) { setConfig('cooler.image', null); toRenderer('cooler:imageCleared', true); }
    try {
      if (sc && it && (it.scopes || []).some(s => s !== sc)) library.setScope(id, sc, false);
      else { await videoFit.cancel(id); library.remove(id); videoFit.removeCopies(id); }
    } catch (e) { return { ok: false, error: e.message, ...libraryPayload(scope) }; }
    return { ok: true, ...libraryPayload(scope) };
  });
  ipcMain.handle('library:openFolder', () => shell.openPath(library.dir));
  // mídia que vem com o app e ainda não foi instalada nesta prateleira
  ipcMain.handle('library:starter', (_, scope) => starter.list(scope));
  ipcMain.handle('library:installStarter', async (_, key, scope) => ({ ...await starter.install(String(key || ''), scope), ...libraryPayload(scope) }));
  ipcMain.handle('library:removeStarter', (_, key, scope) => starter.remove(String(key || ''), scope));
  ipcMain.handle('library:restoreStarter', (_, scope) => starter.restore(scope));
  // captura nativa (DXGI) num processo à parte; os quadros (~120×68 RGBA) vão direto para a janela
  ipcMain.handle('screen:nativeStart', (_, fps) => startCapture(fps));
  ipcMain.handle('screen:nativeStop', () => stopCapture());
  ipcMain.handle('screen:source', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const primary = String(screen.getPrimaryDisplay().id);
    return (sources.find(s => s.display_id === primary) || sources[0])?.id || null;
  });

  ipcMain.handle('folders:add', async (_, kind) => {
    const r = await dialog.showOpenDialog(win, { title: t('main.pickFolder'), properties: ['openDirectory'] });
    if (r.canceled) return store.get(`${kind}Folders`);
    const list = [...new Set([...store.get(`${kind}Folders`), r.filePaths[0]])];
    setConfig(`${kind}Folders`, list);
    return list;
  });
  ipcMain.handle('folders:remove', (_, kind, folder) => {
    const list = store.get(`${kind}Folders`).filter(f => f !== folder);
    setConfig(`${kind}Folders`, list);
    return list;
  });
  ipcMain.handle('folders:userDirs', () => USER);
  ipcMain.handle('system:conflicts', () => conflictingApps());
  ipcMain.on('tray:state', (_, s) => setTrayState(s));
  ipcMain.handle('shortcuts:status', () => shortcutStatus);
  // gravando uma combinação em Ajustes: solta as nossas (o Windows engoliria as teclas antes da janela ver)
  ipcMain.on('shortcuts:suspend', (_, on) => { if (on) globalShortcut.unregisterAll(); else registerShortcuts(); });
  ipcMain.handle('profiles:current', () => profiles?.current() || null);
  // janelas abertas agora (uma por programa), com o ícone do .exe, para "Adicionar programa"
  ipcMain.handle('profiles:windows', async () => {
    let list = [];
    try { list = require('../common/winEvents').openWindows({ skipPid: process.pid }); } catch (e) { console.error('Perfis: janelas', e); }
    const own = path.resolve(process.execPath).toLowerCase();
    list = list.filter(w => path.resolve(w.exe).toLowerCase() !== own && !/\\(explorer|applicationframehost|textinputhost|shellexperiencehost|searchhost|searchapp|startmenuexperiencehost|lockapp|widgets)\.exe$/i.test(w.exe));
    return Promise.all(list.map(async w => ({ exe: w.exe, title: w.title, name: path.basename(w.exe, path.extname(w.exe)), icon: await profileIcon(w.exe) })));
  });
  ipcMain.handle('profiles:pickExe', async () => {
    const r = await dialog.showOpenDialog(win, { title: t('main.pickProgram'), properties: ['openFile'], filters: [{ name: t('main.programsFilter'), extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const exe = r.filePaths[0];
    return { exe, name: path.basename(exe, path.extname(exe)), icon: await profileIcon(exe) };
  });
  ipcMain.handle('profiles:icon', (_, exe) => typeof exe === 'string' && /\.exe$/i.test(exe) ? profileIcon(exe) : null);

  ipcMain.handle('engine:snapshot', () => Object.values(engineCache));
  ipcMain.on('engine:frame', (_, payload) => engineSend('frame', payload));
  ipcMain.on('engine:cmd', (_, type, payload) => { if (UI_COMMANDS.includes(type)) engineSend(type, payload); });
  ipcMain.handle('shell:showItem', (_, p) => shell.showItemInFolder(p));
}

/** RGB das memórias: se já foi ativado, (re)inicia o auxiliar pela tarefa agendada, sem pedir permissão. */
function resumeRam() {
  if (NO_HW || !store.get('ram.enabled')) return;
  // auxiliar de pé: o motor conecta já, sem esperar a próxima varredura (5 s)
  ram.resumeHelper().then(ok => { if (ok) engineConnectRam(); });
}

app.whenReady().then(async () => {
  // remove pastas extras que não existem mais (ex.: programas desinstalados)
  for (const k of ['pluginFolders', 'componentFolders', 'effectFolders']) {
    const list = store.get(k);
    const ok = list.filter(f => fs.existsSync(f));
    if (ok.length !== list.length) store.set(k, ok);
  }
  cooler = new CoolerLcd({ onState: s => toRenderer('cooler:state', s), brightness: store.get('cooler.brightness') });
  ram = new RamSupport({ app, net, dataDir: DATA, t, onStatus: s => toRenderer('ram:status', s) });
  explore = new Explore({ net, dataDir: DATA, bundledDir: path.join(ROOT, 'efeitos-extras'), deleteBundled: app.isPackaged, t });
  // reinstalação com os dados do app apagados: efeitos do Descobrir que sobraram em Documentos voltam para o Descobrir
  try {
    const gone = explore.releaseLeftoverExtras(USER.effects);
    if (gone.length) console.log(`Efeitos de uma instalação anterior devolvidos ao Descobrir: ${gone.map(f => path.basename(f)).join(', ')}`);
  } catch (e) { console.error('Efeitos de uma instalação anterior:', e.message); }
  try {
    const fresh = explore.refreshExtras();
    if (fresh.length) console.log(`Efeitos do pacote atualizados: ${fresh.map(f => path.basename(f)).join(', ')}`);
  } catch (e) { console.error('Efeitos do pacote (atualização):', e.message); }
  for (const step of ['wledIds', 'coolerRotation', 'screenDetail']) {
    try { migrations[step]({ store }); } catch (e) { console.error(`Migração (${step}):`, e); } // nunca impede o app de abrir
  }
  bootEffects = buildCatalog();
  // prateleiras da biblioteca antes da janela abrir (a aba pede só a sua); de novo depois da migração, que pode trazer itens
  try { assignLibraryScopes(); } catch (e) { console.error('Biblioteca (prateleiras):', e); }
  registerIpc();
  createWindow(); // a janela não espera nada do sistema; o motor (que usa a placa-mãe nos plugins) vem logo depois
  win.once('ready-to-show', () => console.log(`[alado] janela pronta ${Math.round(process.uptime() * 1000)} ms depois de abrir`));
  systemInfo = await loadSystemInfo();
  createTray();
  // perfis por programa: sem perfil cadastrado, nada roda (refresh só liga o gancho se houver algum)
  profiles = new AppProfiles({ getList: () => store.get('profiles.list'), onChange: p => toRenderer('profiles:active', p) });
  profiles.refresh();
  registerShortcuts();
  applyLoginItem();
  startEngine();
  resumeRam();
  bootRetries();
  await migrations.mediaToLibrary({ store, library }).catch(e => console.error('Biblioteca (migração):', e)); // nunca impede o app de abrir
  try { migrations.starterNames({ library }); } catch (e) { console.error('Biblioteca (nomes):', e); }
  try { assignLibraryScopes(); } catch (e) { console.error('Biblioteca (prateleiras):', e); }
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, wallpaper.onDisplaysChanged);
  powerMonitor.on('suspend', () => engineSend('shutdown', { suspending: true }));
  // na suspensão o motor parou e o auxiliar de memória pode ter saído por falta de clientes
  powerMonitor.on('resume', () => { console.log('Voltou da suspensão'); engineSend('resume', {}); resumeRam(); });
  // tela desbloqueada (entrar de novo na conta): outro programa pode ter tomado os dispositivos no bloqueio
  powerMonitor.on('unlock-screen', () => { console.log('Tela desbloqueada: buscando dispositivos'); engineSend('rescan', {}); resumeRam(); });

  videoFit.tidy(new Set(library.items.map(i => i.id)));
  wallpaper.start();
});

app.on('before-quit', async e => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  win?.hide(); // sai da tela na hora; cooler e motor ainda levam até ~2 s para parar direito
  profiles?.teardown();
  globalShortcut.unregisterAll();
  try { store.saveNow(); } catch (err) { console.error('Falha ao salvar a configuração:', err.message); }
  wallpaper.stop();
  stopCapture();
  await cooler?.close();
  await stopEngine();
  try { engine?.kill(); } catch {}
  tray?.destroy();
  app.exit(0);
});

app.on('window-all-closed', () => { if (quitting) app.quit(); });
