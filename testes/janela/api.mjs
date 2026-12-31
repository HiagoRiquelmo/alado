// Mesmos comandos nas duas pontes (window.api): respostas, avisos recebidos e arquivos gravados têm de ser iguais.
import fs from 'fs'; import path from 'path'; import { open, server, norm, roots } from './par.mjs'; import { sleep } from './cdp.mjs';
const PORT = 8791, H = `http://127.0.0.1:${PORT}`, srv = await server(PORT);
const { P, pages, kill } = await open({ extra: { exploreSources: [`${H}/pasta/index.json`, `${H}/vai.json`, `${H}/errado.json`, `${H}/404.json`, 'http://127.0.0.1:59999/x'] } });
const M = i => JSON.stringify(path.join(P[i], 'midia')).slice(1, -1), D = 'data:image/png;base64,iVBORw0KGgo=';
const passos = i => `
  const r = [], ev = []; const api = window.api;
  api.shortcuts.onStatus(s => ev.push(['atalhos', s])); api.cooler.onImageCleared(x => ev.push(['limpou', x])); api.profiles.onActive(x => ev.push(['perfil', x]));
  const lentos = []; const c = async (n, f) => { const t0 = performance.now(); let v; try { v = await f(); } catch (e) { v = 'ERRO ' + e.message; } r.push([n, v === undefined ? null : v]); const d = performance.now() - t0; if (d > 150) lentos.push(n + ' ' + Math.round(d)); return v; };
  const M = '${M(i)}\\\\';
  await new Promise(r => setTimeout(r, 2500)); await c('store', () => api.store.get()); await c('i18n', () => api.i18n.get());
  const fx = await c('efeitos', () => api.effects.list()); await c('efeitos2', () => api.effects.list());
  for (const e of fx) await c('ler ' + e.id, () => api.effects.read(e.id));
  await c('ler nada', () => api.effects.read('x')); await c('thumb', () => api.effects.saveThumb('user:Esquisito.html', '${D}')); await c('thumb ruim', () => api.effects.saveThumb('a', 'data:x')); await c('efeitos3', () => api.effects.list());
  const ex = await c('descobrir', () => api.explore.list(false)); await c('descobrir de novo', () => api.explore.list(true));
  for (const k of ex.items.slice(0, 2).map(x => x.key).concat(ex.items.filter(x => !x.bundled).map(x => x.key), 'nada')) { await c('ver ' + k, () => api.explore.read(k)); await c('instalar ' + k, () => api.explore.install(k)); }
  await c('varios', () => api.explore.installMany([ex.items[2].key, 'nada', ex.items[3].key])); await c('descobrir 3', () => api.explore.list(false));
  await c('tirar instalado', () => api.explore.removeFromApp(ex.items[2].key)); await c('tirar', () => api.explore.removeFromApp(ex.items[5].key)); await c('tirar nada', () => api.explore.removeFromApp('zz')); await c('descobrir 4', () => api.explore.list(false));
  await c('restaurar', () => api.explore.restoreRemoved()); await c('restaurar 2', () => api.explore.restoreRemoved());
  await c('desinstalar', () => api.effects.uninstall('user:Esquisito.html')); await c('desinstalar fixo', () => api.effects.uninstall(fx[0].id)); await c('desinstalar capa', () => api.effects.uninstall('user:Sub/sem titulo.HTM'));
  const d5 = await c('descobrir 5', () => api.explore.list(false)); const loc = d5.items.find(x => x.local); await c('instalar local', () => api.explore.install(loc.key)); await c('descobrir 6', () => api.explore.list(false));
  await c('fonte http', () => api.explore.addSource('http://a')); await c('fonte morta', () => api.explore.addSource('https://127.0.0.1:59999/a')); await c('tirar fonte', () => api.explore.removeSource('http://127.0.0.1:59999/x'));
  await c('componentes', () => api.components.list()); await c('pastas', () => api.folders.userDirs()); await c('tirar pasta', () => api.folders.remove('effect', fx.length ? 'z' : ''));
  for (const s of ['wallpaper', 'cooler', undefined, 'x']) await c('biblioteca ' + s, () => api.library.list(s));
  const im = await c('importar', () => api.library.importPaths([M + 'um.png', M + 'copia.png', M + 'Dois.GIF', M + 'v.mp4', M + 'n.txt', M + 'falta.png', 5], 'wallpaper')); await c('importar cooler', () => api.library.importPaths([M + 'um.png', M + 'v.mp4'], 'cooler'));
  const [a, b, v] = im.added;
  await c('renomear', () => api.library.rename(a, '  Nome novo  ', 'cooler')); await c('renomear vazio', () => api.library.rename(a, '  ', 'cooler')); await c('mover', () => api.library.move(b, 'wallpaper', 'cooler')); await c('mover video', () => api.library.move(v, 'wallpaper', 'cooler')); await c('miniatura nada', () => api.library.thumb('zz'));
  await c('fundo', () => api.wallpaper.get()); await c('cooler', () => api.cooler.set({ item: a, brightness: 60 })); await c('cooler ajuste', () => api.cooler.set({ transform: { sx: 9, sy: 1.23456, rot: 270, x: 'a', y: 2 } })); await c('cooler troca', () => api.cooler.set({ item: b })); await c('cooler volta', () => api.cooler.set({ item: a })); await c('cooler video', () => api.cooler.set({ item: v }));
  await c('cooler volta 2', () => api.cooler.set({ item: a, enabled: true })); await c('dados', async () => { const x = await api.cooler.imageData(); return [x instanceof Uint8Array, x.length, [...x.slice(0, 8)]]; });
  await c('excluir em uso', () => api.library.remove(a, false, 'cooler')); await c('excluir forçado', () => api.library.remove(a, true, 'cooler')); await c('excluir', () => api.library.remove(a, true)); await c('excluir nada', () => api.library.remove('zz', false, 'cooler'));
  for (const s of ['wallpaper', 'cooler']) { const st = await c('inicial ' + s, () => api.library.starter(s)); if (st.items.length) { await c('inicial instala ' + s, () => api.library.installStarter(st.items[0].key, s)); if (st.items[1]) { await c('inicial tira ' + s, () => api.library.removeStarter(st.items[1].key, s)); } await c('inicial depois ' + s, () => api.library.starter(s)); await c('inicial volta ' + s, () => api.library.restoreStarter(s)); } } await c('inicial nada', () => api.library.installStarter('x', 'cooler'));
  for (const h of ['', 'a b', 'http://127.0.0.1:${PORT}/x', '127.0.0.1:${PORT}', '127.0.0.1:59999', 'HTTPS://127.0.0.1:${PORT}', 'a:b']) await c('wled ' + h, () => api.wled.probe(h));
  await c('wled grava', () => api.wled.set([{ host: 'a', ledCount: 9000 }, { host: '', ledCount: 1 }, { host: 'b', name: 5, ledCount: '7.9' }, null])); await c('wled ruim', () => api.wled.set('x'));
  await c('atalhos', () => api.shortcuts.status());
  api.store.set('shortcuts', { enabled: true, keys: { next: 'Control+Alt+Shift+F22', prev: 'control+alt+shift+f22', brightUp: '', brightDown: 'Control+Foo', allOff: 'Control+Alt+Shift+num7' } }); await c('atalhos 2', () => api.shortcuts.status()); api.shortcuts.suspend(true); api.shortcuts.suspend(false); await c('atalhos 3', () => api.shortcuts.status()); api.store.set('shortcuts.enabled', false); await c('atalhos 4', () => api.shortcuts.status());
  api.store.set('presets.a.b', { z: 1, 2: 'x', 1: 1.5e-7, s: '\\u2028"é' }); api.store.set('presets.a.c', undefined); api.store.set('favorites', ['x']); api.store.set('favorites', undefined); api.store.set('devices.abc', { params: { p: 1 }, brightness: 50 }); await c('store 2', () => api.store.get());
  for (const l of ['en', 'es', 'xx']) await c('idioma ' + l, async () => { const x = await api.i18n.set(l); return [x.lang, Object.keys(x.dict).length]; }); await c('idioma en', () => api.i18n.set('en')); await c('erro traduzido', () => api.explore.read('nada')); await c('wled en', () => api.wled.probe('a b'));
  await c('perfil', () => api.profiles.current()); await c('icone ruim', () => api.profiles.icon('x.txt')); await c('icone', async () => (await api.profiles.icon('C:\\\\Windows\\\\System32\\\\notepad.exe') || '').slice(0, 30)); await c('janelas', async () => (await api.profiles.windows()).map(w => [w.exe, w.name, !!w.icon]).sort());
  await c('conflitos', () => api.system.conflicts()); await c('memoria', async () => Object.keys(await api.system.memory())); await c('ram', () => api.ram.status());
  api.engine.cmd('rescan', {}); api.engine.cmd('proibido', {}); await new Promise(r => setTimeout(r, 1200)); await c('motor', () => api.engine.snapshot());
  return JSON.stringify([r, ev, lentos]);`;
// ids sorteadas, id da pasta extra (vem do caminho) e miniaturas que a tela vai criando enquanto o teste anda
const neutro = s => s.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<uuid>").replace(/extra-[0-9a-f]{8}/g, "extra-#").replace(/"thumb(\\?)":(\s*)(null|\\?"[^"]*")/g, '"thumb":0');
try {
  const out = await Promise.all(pages.map(async (p, i) => { const t = Date.now(); const s = await p.ev(`(async()=>{${passos(i)}})()`); console.log(i ? 'novo' : 'original', Date.now() - t, 'ms'); return JSON.parse(neutro(norm(s, P[i], roots[i]))); }));
  out.forEach((o, i) => console.log(i ? 'novo' : 'original', 'mais lentos:', o[2].join(', '))); await sleep(1200);
  const limpa = o => JSON.parse(JSON.stringify(o ?? null, (k, v) => ['addedAt', 'usedAt', 'mtime', 'installedAt', 'featuredKey', 'featured'].includes(k) ? '#' : v)); let bad = 0;
  const cmp = (n, a, b) => { a = JSON.stringify(limpa(a)); b = JSON.stringify(limpa(b)); if (a === b) return; bad++; let k = 0; while (a[k] === b[k]) k++; console.log(`DIFERENTE ${n}\n  orig …${a.slice(Math.max(0, k - 90), k + 130)}\n  novo …${b.slice(Math.max(0, k - 90), k + 130)}`); };
  const rust = new Map(out[1][0]); for (const [n, v] of new Map(out[0][0])) cmp(n, v, rust.get(n)); cmp('avisos', out[0][1], out[1][1]);
  const tree = i => fs.readdirSync(P[i], { recursive: true }).filter(f => /^(data|docs)/.test(f) && fs.statSync(path.join(P[i], f)).isFile() && (/^docs|^data\\(biblioteca|config|explore|efeitos)/.test(f))).sort();
  cmp('lista de arquivos', tree(0).map(f => f.replace(/explore-cache\\.*/, 'cache')), tree(1).map(f => f.replace(/explore-cache\\.*/, 'cache')));
  for (const f of tree(0)) { if (/thumbs|miniaturas/.test(f) || !fs.existsSync(path.join(P[1], f))) continue; const [a, b] = P.map((p, i) => { const x = fs.readFileSync(path.join(p, f)); return /json$/.test(f) ? neutro(norm(x.toString(), p, roots[i])).replace(/"(addedAt|cooler|wallpaper|installedAt|boot|key)": ("[^"]*"|\d+)/g, '"$1": #') : x.toString('latin1'); }); if (a !== b) cmp('arquivo ' + f, a, b); }
  console.log(`${out[0][0].length} pedidos, ${tree(0).length} arquivos: ${bad ? bad + ' diferenças' : 'TUDO IGUAL'}`);
  for (const [i, p] of pages.entries()) if (p.errs.length) console.log(i ? 'novo' : 'original', [...new Set(p.errs)].slice(0, 5));
} finally { pages.forEach(p => p.close()); kill(); srv.close(); }
process.exit(0);
