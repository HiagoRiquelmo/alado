// window.api: a mesma ponte do app original (src/preload/preload.js), falando com o Rust pelas mensagens da WebView2.
(() => {
  // as mensagens vão como texto: a WebView2 põe em ordem alfabética as chaves de um objeto
  if (window.top !== window) return; // os efeitos (iframes isolados) não têm ponte
  const host = window.chrome.webview, waiting = new Map(), listeners = new Map();
  let next = 1, fileNo = 1;
  const clean = a => { while (a.length && a[a.length - 1] === undefined) a.pop(); return a; };
  const send = (channel, ...a) => host.postMessage(JSON.stringify([0, channel, clean(a)]));
  const invoke = (channel, ...a) => new Promise((ok, fail) => { const id = next++; waiting.set(id, [ok, fail, channel]); host.postMessage(JSON.stringify([id, channel, clean(a)])); });
  const listen = (channel, map = x => x) => cb => {
    const h = x => cb(map(x));
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(h);
    return () => listeners.get(channel).delete(h);
  };
  host.addEventListener('message', e => {
    if (e.data[0] !== '{') return media(e.data);
    const m = JSON.parse(e.data);
    if (m.c !== undefined) { for (const h of [...listeners.get(m.c) || []]) { try { h(m.a); } catch (x) { setTimeout(() => { throw x; }); } } return; }
    const w = waiting.get(m.i);
    if (!w) return;
    waiting.delete(m.i);
    if (m.e !== undefined) w[1](new Error(`Error invoking remote method '${w[2]}': Error: ${m.e}`)); else w[0](m.v);
  });
  // quadro de cores: um texto só, com o índice em JSON e cada byte num caractere (sem passar por JSON nem base64)
  const frame = payload => {
    const parts = [], put = u => (parts.push(u), u.length);
    const head = Object.entries(payload).map(([id, f]) => [id, f.device && [f.device.w, f.device.h, put(f.device.data)],
      Object.entries(f.subs).map(([n, g]) => [n, g.w, g.h, put(g.data)]), Object.entries(f.channels).map(([n, d]) => [n, put(d)])]);
    let s = JSON.stringify(head) + '\x01';
    for (const u of parts) for (let i = 0; i < u.length; i += 8192) {
      const w = Uint16Array.from(u.subarray(i, i + 8192));
      for (let j = 0; j < w.length; j++) w[j] += 256;
      s += String.fromCharCode.apply(null, w);
    }
    host.postMessage(s);
  };
  // Ambientação: imagem da tela e som do PC. Os dados vêm em memória compartilhada com o Rust (pedida no primeiro uso) e
  // cada mensagem só diz onde: "s<posição>,<largura>,<altura>" (RGBA) ou "a<posição>,<amostras>,<taxa>" (2 canais).
  let mem = null, asked = false, early = [], onScreenFrame = null, firstFrame = null;
  const needMemory = () => { if (!asked) { asked = true; send('pipe'); } };
  host.addEventListener('sharedbufferreceived', e => { mem = e.getBuffer(); const q = early; early = []; q.forEach(media); });
  function media(text) {
    if (!mem) { if (early.length < 8) early.push(text); return; }
    const [at, a, b] = text.slice(1).split(',').map(Number);
    if (text[0] === 's') {
      const f = { w: a, h: b, data: new Uint8Array(mem, at, a * b * 4) };
      // o primeiro quadro pode chegar antes da resposta de "captura ligada": com a tela parada seria o único, então espera
      if (onScreenFrame) onScreenFrame(f); else firstFrame = { ...f, data: f.data.slice() };
      return;
    }
    for (const s of sounds) {
      s.time ??= performance.now() * 1000;
      s.writer.write(new AudioData({ format: 'f32', sampleRate: b, numberOfFrames: a, numberOfChannels: 2, timestamp: s.time, data: new Float32Array(mem, at, a * 2) })).catch(() => {});
      s.time += a / b * 1e6;
    }
  }
  // A página pede o som do sistema como no Electron (chromeMediaSource: 'desktop'); a WebView2 recusa esse pedido, então
  // o som vem do Rust e sai daqui como a mesma faixa de áudio.
  const sounds = new Set(), devices = navigator.mediaDevices, real = devices?.getUserMedia?.bind(devices);
  const systemSound = async () => {
    needMemory();
    const track = new MediaStreamTrackGenerator({ kind: 'audio' }), s = { track, writer: track.writable.getWriter() }, stop = track.stop.bind(track);
    track.stop = () => { if (sounds.delete(s) && !sounds.size) send('sound:stop'); stop(); };
    sounds.add(s);
    try { await invoke('sound:start'); } catch (e) { track.stop(); throw e; }
    return new MediaStream([track]);
  };
  if (real) devices.getUserMedia = c => (c?.audio?.mandatory?.chromeMediaSource === 'desktop' ? systemSound() : real(c));
  listen('sound:ended')(() => { for (const s of [...sounds]) s.track.dispatchEvent(new Event('ended')); });
  const base64 = u => { if (u.toBase64) return u.toBase64(); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
  const bytes = s => { if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s); const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  const api = {
    store: { get: () => invoke('store:get'), set: (keyPath, value) => send('store:set', keyPath, value) },
    effects: {
      list: () => invoke('effects:list'), read: id => invoke('effects:read', id), import: () => invoke('effects:import'), uninstall: id => invoke('effects:uninstall', id),
      openFolder: () => invoke('effects:openFolder'), saveThumb: (id, dataUrl) => invoke('effects:saveThumb', id, dataUrl)
    },
    explore: {
      list: refresh => invoke('explore:list', refresh), read: key => invoke('explore:read', key), install: key => invoke('explore:install', key), installMany: keys => invoke('explore:installMany', keys),
      addSource: url => invoke('explore:addSource', url), removeSource: url => invoke('explore:removeSource', url), removeFromApp: key => invoke('explore:removeFromApp', key), restoreRemoved: () => invoke('explore:restoreRemoved')
    },
    ram: { status: () => invoke('ram:status'), enable: () => invoke('ram:enable'), onStatus: listen('ram:status') },
    onTray: listen('tray'),
    tray: { setState: s => send('tray:state', s) },
    shortcuts: { status: () => invoke('shortcuts:status'), onStatus: listen('shortcuts:status'), suspend: on => send('shortcuts:suspend', !!on) },
    profiles: { current: () => invoke('profiles:current'), onActive: listen('profiles:active'), windows: () => invoke('profiles:windows'), pickExe: () => invoke('profiles:pickExe'), icon: exe => invoke('profiles:icon', exe) },
    onBackground: listen('window:background', bg => !!bg),
    onVerse: listen('window:verse'),
    components: { list: () => invoke('components:list') },
    folders: { add: kind => invoke('folders:add', kind), remove: (kind, folder) => invoke('folders:remove', kind, folder), userDirs: () => invoke('folders:userDirs') },
    system: { conflicts: () => invoke('system:conflicts'), memory: () => invoke('app:memory') },
    engine: { frame, snapshot: () => invoke('engine:snapshot'), cmd: (type, payload) => send('engine:cmd', type, payload), on: listen('engine') },
    shell: { showItem: p => invoke('shell:showItem', p) },
    screen: { source: () => invoke('screen:source'), startNative: fps => { needMemory(); return invoke('screen:nativeStart', fps); }, stopNative: () => { firstFrame = null; return invoke('screen:nativeStop'); },
      onFrame: cb => { onScreenFrame = cb; if (firstFrame) { const f = firstFrame; firstFrame = null; queueMicrotask(() => cb(f)); } return () => { if (onScreenFrame === cb) onScreenFrame = null; }; }, onNativeStatus: listen('screen:nativeStatus') },
    cooler: {
      status: () => invoke('cooler:status'), set: patch => invoke('cooler:set', patch), onImageCleared: listen('cooler:imageCleared'), frame: jpeg => invoke('cooler:frame', base64(new Uint8Array(jpeg))),
      // bytes, como no Electron: o arquivo vem em base64
      imageData: () => invoke('cooler:imageData').then(bytes), ready: () => invoke('cooler:ready'), onState: listen('cooler:state')
    },
    wled: { probe: h => invoke('wled:probe', h), set: list => invoke('wled:set', list) },
    wallpaper: { get: () => invoke('wallpaper:get'), set: patch => invoke('wallpaper:set', patch), onStatus: listen('wallpaper:status'), watchMemory: on => send('wallpaper:watchMemory', !!on), onMemory: listen('wallpaper:memory') },
    library: {
      list: scope => invoke('library:list', scope), import: scope => invoke('library:import', scope), importPaths: (paths, scope) => invoke('library:importPaths', paths, scope),
      remove: (id, force, scope) => invoke('library:remove', id, !!force, scope), rename: (id, name, scope) => invoke('library:rename', id, name, scope), move: (id, from, to) => invoke('library:move', id, from, to),
      thumb: id => invoke('library:thumb', id), openFolder: () => invoke('library:openFolder'), starter: scope => invoke('library:starter', scope), installStarter: (key, scope) => invoke('library:installStarter', key, scope),
      removeStarter: (key, scope) => invoke('library:removeStarter', key, scope), restoreStarter: scope => invoke('library:restoreStarter', scope),
      // só o lado do Rust sabe o caminho: o arquivo vai para lá com um número, e o número faz as vezes do caminho
      pathForFile: file => { const id = `alado-arquivo:${fileNo++}`; host.postMessageWithAdditionalObjects(JSON.stringify([0, 'file', [id]]), [file]); return id; }
    },
    i18n: { get: () => invoke('i18n:get'), set: lang => invoke('i18n:set', lang) },
    relaunch: () => invoke('app:relaunch')
  };
  const freeze = o => { for (const v of Object.values(o)) if (typeof v === 'object') Object.freeze(v); return Object.freeze(o); };
  Object.defineProperty(window, 'api', { value: freeze(api), enumerable: true });
})();
