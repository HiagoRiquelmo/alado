// Abre o app original e o novo com perfis de teste iguais, sem hardware, e devolve as duas páginas.
import fs from 'fs'; import path from 'path'; import http from 'http'; import zlib from 'zlib'; import { spawn } from 'child_process'; import { connect } from './cdp.mjs';
export const S = process.env.PASTA, ELECTRON = 'C:/Alado/alado/node_modules/electron/dist/electron.exe';
const UI = path.resolve(import.meta.dirname, '../../ui');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fx = (t, m = '', b = '<canvas></canvas>') => `<!doctype html><html><head><title>${t}</title>${m}</head><body>${b}</body></html>`;
const ESQUISITO = fx(' Ação &amp; Luz\n', `<META Property='speed' label="Velocidade" type="NUMBER" min="1" max='10' step=".5" default="abc"/>
<meta property="cor" type="color"><meta property="modo" type="combobox" values=" a, b ,,c "><meta property="liga" type="boolean" default="TRUE"><meta property="hx" type="hue" min="0x10">
<meta property="" type="number"><meta data-property="falso" default="1"><metadata property="nao" default="2"><meta description="Diz 'oi' > fim"><meta description='outra "coisa"'><meta publisher="Eu"><meta screen-capture="true">
<meta property="txt" default = "a > b"><meta property="n" type="number" min="3">`);
export function server(port) {
  const s = http.createServer((q, r) => {
    const j = (o, h = {}) => { r.writeHead(200, { 'Content-Type': 'application/json', ...h }); r.end(typeof o === 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)); };
    const u = q.url;
    if (u.startsWith('/pasta/index.json')) return j({ name: 'Fonte', effects: [{ id: 'a', name: 'Remoto Á/1', file: 'x y.html', image: '../img/a.png?v=1', tags: ['t', 2], version: '1.10' }, { id: 7, name: 'Sete', file: '/abs/b.html', category: 'C', updated: '2026-01-01' }, { id: 'sem' }, { id: 'ruim', name: 'R', file: 'http://[ruim' }, { id: 'nc', name: 'Sem canvas', file: 'nc.html' }, { id: 'g', name: 'Grande', file: 'grande.html' }, { id: '404', name: 'Falta', file: 'falta.html' }] });
    if (u === '/zip.json') return j(zlib.gzipSync(JSON.stringify({ name: 'Zip', effects: [] })), { 'Content-Encoding': 'gzip' });
    if (u === '/vai.json') { r.writeHead(302, { Location: '/zip.json' }); return r.end(); }
    if (u === '/errado.json') return j({ nada: 1 });
    if (u === '/pasta/x%20y.html') { r.writeHead(200); return r.end(fx('Remoto', '<meta property="v" type="number" default="3">')); }
    if (u === '/abs/b.html') { r.writeHead(200); return r.end(fx('B')); }
    if (u === '/pasta/nc.html') { r.writeHead(200); return r.end(fx('NC', '', 'nada')); }
    if (u === '/pasta/grande.html') { r.writeHead(200); return r.end(Buffer.alloc(3 << 20, 65)); }
    if (u.startsWith('/img/a.png')) { r.writeHead(200); return r.end(PNG); }
    if (u === '/json/info') return j({ leds: { count: 60 }, name: 'Fita', ver: '0.14' });
    r.writeHead(404); r.end('nao');
  });
  return new Promise(ok => s.listen(port, '127.0.0.1', () => ok(s)));
}
export const PORTAS = [20000 + process.pid % 20000, 40001 + process.pid % 20000];
export function profile(name, extra = {}) {
  const p = path.join(S, 'par', `${name}-${process.pid}`);
  const mk = d => { fs.mkdirSync(path.join(p, d), { recursive: true }); return path.join(p, d); };
  const fxd = mk('docs/Alado/Effects/Sub'), up = path.dirname(fxd), ext = mk('extra'), comp = mk('docs/Alado/Components/a'), midia = mk('midia'); mk('data');
  fs.writeFileSync(path.join(up, 'Esquisito.html'), ESQUISITO); fs.writeFileSync(path.join(fxd, 'sem titulo.HTM'), '<canvas>'); fs.writeFileSync(path.join(fxd, 'sem titulo.png'), PNG);
  fs.writeFileSync(path.join(up, 'Capa Maiuscula.html'), fx('')); fs.writeFileSync(path.join(up, 'Capa Maiuscula.PNG'), PNG); fs.writeFileSync(path.join(ext, 'E.html'), fx('Extra'));
  fs.writeFileSync(path.join(comp, 'c.json'), JSON.stringify({ ProductName: 'Fan', Width: 2, Height: 1, LedCoordinates: [[0, 0], [1, 0]], LedMapping: [1] })); fs.writeFileSync(path.join(comp, 'ruim.json'), '{');
  fs.writeFileSync(path.join(midia, 'um.png'), PNG); fs.writeFileSync(path.join(midia, 'copia.png'), PNG); fs.writeFileSync(path.join(midia, 'Dois.GIF'), Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20, 1)])); fs.writeFileSync(path.join(midia, 'v.mp4'), Buffer.alloc(5000, 3)); fs.writeFileSync(path.join(midia, 'n.txt'), 'x');
  const t = new Date('2026-05-05T10:00:00.123Z'); for (const f of fs.readdirSync(p, { recursive: true, withFileTypes: true })) if (f.isFile()) fs.utimesSync(path.join(f.parentPath, f.name), t, t);
  fs.writeFileSync(path.join(p, 'data/config.json'), JSON.stringify({ virtualDevices: true, effectFolders: [ext, path.join(p, 'sumiu')], app: { startWithWindows: false }, ...extra }));
  return p;
}
if (!fs.readFileSync(path.join(S, 'copia/src/main/coolerLcd.js'), 'utf8').includes('a tela real não é tocada')) throw new Error('cópia do original sem o bloqueio do watercooler');
export async function open({ extra, hidden = true, only } = {}) {
  const P = [profile('orig', extra), profile('rust', extra)], flags = p => [`--profile=${p}`, '--no-hardware', ...(hidden ? ['--hidden'] : [])], procs = [];
  if (only !== 'rust') procs[0] = spawn(ELECTRON, [path.join(S, 'copia'), ...flags(P[0]), '--remote-debugging-port=' + PORTAS[0]], { stdio: 'ignore' });
  if (only !== 'orig') procs[1] = spawn(path.join(S, 'alvo/release/alado.exe'), flags(P[1]), { stdio: 'ignore', env: { ...process.env, ALADO_UI: UI, ALADO_DEPURAR: String(PORTAS[1]) } });
  const kill = () => procs.forEach(p => p?.kill());
  try { return { P, procs, kill, pages: await Promise.all(PORTAS.map((p, i) => procs[i] ? connect(p, 40) : null)) }; } catch (e) { kill(); throw e; }
}
/** Tira do resultado o que é de cada perfil: as pastas (como caminho, em JSON e em URL). */
export const norm = (s, p, root) => { const v = [[p, '<P>'], [root, '<R>']]; for (const [a, b] of v) { const w = a.replaceAll('/', '\\'); for (const f of [JSON.stringify(w).slice(1, -1).replaceAll('\\', '\\\\'), JSON.stringify(w).slice(1, -1), w, encodeURI(w.replaceAll('\\', '/'))]) s = s.replaceAll(f, b); } return s; };
export const roots = [path.join(S || '', 'copia'), UI];
