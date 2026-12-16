'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel, map = (_, x) => x) => cb => { const h = (...a) => cb(map(...a)); ipcRenderer.on(channel, h); return () => ipcRenderer.removeListener(channel, h); };

// Quadros de cores (janela → motor) e da captura de tela (captura → janela) vão por canais diretos entre os processos,
// sem passar pelo principal a cada quadro. O principal entrega um canal novo quando a janela, o motor ou a captura
// (re)iniciam (main.js, linkDirect); enquanto não há canal, os quadros do motor vão por ele.
let enginePort = null, screenPort = null, onScreenFrame = null, firstFrame = null;
ipcRenderer.on('direct:engine', e => { enginePort?.close(); enginePort = e.ports[0]; enginePort.onclose = () => { if (enginePort === e.ports[0]) enginePort = null; }; });
ipcRenderer.on('direct:screen', e => {
  screenPort?.close(); screenPort = e.ports[0]; firstFrame = null;
  // o primeiro quadro pode chegar antes da resposta de "captura ligada": com a tela parada seria o único, então espera
  screenPort.onmessage = m => { if (onScreenFrame) onScreenFrame(m.data); else firstFrame = m.data; };
});

contextBridge.exposeInMainWorld('api', {
  store: {
    get: () => ipcRenderer.invoke('store:get'),
    set: (keyPath, value) => ipcRenderer.send('store:set', keyPath, value)
  },
  effects: {
    list: () => ipcRenderer.invoke('effects:list'),
    read: id => ipcRenderer.invoke('effects:read', id),
    import: () => ipcRenderer.invoke('effects:import'),
    uninstall: id => ipcRenderer.invoke('effects:uninstall', id),
    openFolder: () => ipcRenderer.invoke('effects:openFolder'),
    saveThumb: (id, dataUrl) => ipcRenderer.invoke('effects:saveThumb', id, dataUrl)
  },
  explore: {
    list: refresh => ipcRenderer.invoke('explore:list', refresh),
    read: key => ipcRenderer.invoke('explore:read', key),
    install: key => ipcRenderer.invoke('explore:install', key),
    installMany: keys => ipcRenderer.invoke('explore:installMany', keys),
    addSource: url => ipcRenderer.invoke('explore:addSource', url),
    removeSource: url => ipcRenderer.invoke('explore:removeSource', url),
    removeFromApp: key => ipcRenderer.invoke('explore:removeFromApp', key),
    restoreRemoved: () => ipcRenderer.invoke('explore:restoreRemoved')
  },
  ram: {
    status: () => ipcRenderer.invoke('ram:status'),
    enable: () => ipcRenderer.invoke('ram:enable'),
    onStatus: listen('ram:status')
  },
  onTray: listen('tray'),
  // estado do menu da bandeja (pausado, desligado, brilho), atalhos globais e perfis por programa
  tray: { setState: s => ipcRenderer.send('tray:state', s) },
  shortcuts: { status: () => ipcRenderer.invoke('shortcuts:status'), onStatus: listen('shortcuts:status'), suspend: on => ipcRenderer.send('shortcuts:suspend', !!on) },
  profiles: {
    current: () => ipcRenderer.invoke('profiles:current'),
    onActive: listen('profiles:active'),
    windows: () => ipcRenderer.invoke('profiles:windows'),
    pickExe: () => ipcRenderer.invoke('profiles:pickExe'),
    icon: exe => ipcRenderer.invoke('profiles:icon', exe)
  },
  onBackground: listen('window:background', (_, bg) => !!bg),
  onVerse: listen('window:verse'), // a janela voltou (restaurada ou aberta da bandeja): versículo novo
  components: {
    list: () => ipcRenderer.invoke('components:list')
  },
  folders: {
    add: kind => ipcRenderer.invoke('folders:add', kind),
    remove: (kind, folder) => ipcRenderer.invoke('folders:remove', kind, folder),
    userDirs: () => ipcRenderer.invoke('folders:userDirs')
  },
  system: {
    conflicts: () => ipcRenderer.invoke('system:conflicts'),
    memory: () => ipcRenderer.invoke('app:memory') // { window, engine, wallpaper, other, total } em MB (Ajustes)
  },
  engine: {
    frame: payload => (enginePort ? enginePort.postMessage(payload) : ipcRenderer.send('engine:frame', payload)),
    snapshot: () => ipcRenderer.invoke('engine:snapshot'),
    cmd: (type, payload) => ipcRenderer.send('engine:cmd', type, payload),
    on: listen('engine')
  },
  shell: {
    showItem: p => ipcRenderer.invoke('shell:showItem', p)
  },
  screen: {
    source: () => ipcRenderer.invoke('screen:source'), // id da tela principal para o Ambiente da Tela
    startNative: fps => ipcRenderer.invoke('screen:nativeStart', fps), // captura DXGI: { ok, w, h } ou { ok:false, error }
    stopNative: () => ipcRenderer.invoke('screen:nativeStop'),
    // { w, h, data: Uint8Array RGBA }; um interessado por vez (o Ambiente da Tela). Devolve a função que desliga.
    onFrame: cb => { onScreenFrame = cb; if (firstFrame) { const f = firstFrame; firstFrame = null; queueMicrotask(() => cb(f)); } return () => { if (onScreenFrame === cb) onScreenFrame = null; }; },
    onNativeStatus: listen('screen:nativeStatus')
  },
  cooler: {
    status: () => ipcRenderer.invoke('cooler:status'),
    set: patch => ipcRenderer.invoke('cooler:set', patch), // { item } escolhe uma imagem da biblioteca
    onImageCleared: listen('cooler:imageCleared'),          // a imagem em uso foi excluída da biblioteca
    frame: jpeg => ipcRenderer.invoke('cooler:frame', jpeg), // ArrayBuffer com um JPEG do tamanho da tela
    imageData: () => ipcRenderer.invoke('cooler:imageData'),
    ready: () => ipcRenderer.invoke('cooler:ready'),
    onState: listen('cooler:state')
  },
  wled: {
    probe: host => ipcRenderer.invoke('wled:probe', host),
    set: list => ipcRenderer.invoke('wled:set', list)
  },
  wallpaper: {
    get: () => ipcRenderer.invoke('wallpaper:get'),
    set: patch => ipcRenderer.invoke('wallpaper:set', patch), // { item } escolhe um arquivo da biblioteca
    onStatus: listen('wallpaper:status'),
    watchMemory: on => ipcRenderer.send('wallpaper:watchMemory', !!on), // só com a aba aberta
    onMemory: listen('wallpaper:memory')
  },
  // biblioteca de mídia (src/main/library.js): { items, totalBytes, usage } em todas as respostas
  // scope: prateleira da aba ('wallpaper' ou 'cooler'); sem scope, a biblioteca inteira
  library: {
    list: scope => ipcRenderer.invoke('library:list', scope),
    import: scope => ipcRenderer.invoke('library:import', scope),
    importPaths: (paths, scope) => ipcRenderer.invoke('library:importPaths', paths, scope),
    remove: (id, force, scope) => ipcRenderer.invoke('library:remove', id, !!force, scope),
    rename: (id, name, scope) => ipcRenderer.invoke('library:rename', id, name, scope),
    move: (id, from, to) => ipcRenderer.invoke('library:move', id, from, to),
    thumb: id => ipcRenderer.invoke('library:thumb', id), // URL da miniatura (gera se faltar)
    openFolder: () => ipcRenderer.invoke('library:openFolder'),
    starter: scope => ipcRenderer.invoke('library:starter', scope), // mídia que vem com o app, ainda não instalada
    installStarter: (key, scope) => ipcRenderer.invoke('library:installStarter', key, scope),
    removeStarter: (key, scope) => ipcRenderer.invoke('library:removeStarter', key, scope),
    restoreStarter: scope => ipcRenderer.invoke('library:restoreStarter', scope),
    /** Caminho no disco de um arquivo arrastado para a janela (File do evento de soltar). */
    pathForFile: file => webUtils.getPathForFile(file)
  },
  i18n: {
    get: () => ipcRenderer.invoke('i18n:get'),     // { lang, dict, base, langs }
    set: lang => ipcRenderer.invoke('i18n:set', lang)
  },
  relaunch: () => ipcRenderer.invoke('app:relaunch')
});
