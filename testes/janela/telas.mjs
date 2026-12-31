import fs from 'fs'; import zlib from 'zlib'; import { connect, sleep } from './cdp.mjs'; import { open, PORTAS } from './par.mjs'; const { kill } = await open({ hidden: false, extra: { effectFolders: [], ui: { view: 'lighting' } } }); const SAIDA = process.env.PASTA + '/telas/'; fs.mkdirSync(SAIDA, { recursive: true }); await sleep(5000);
function png(b) { let p = 8, W, H, ct, id = []; while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); if (t === 'IHDR') { W = d.readUInt32BE(0); H = d.readUInt32BE(4); ct = d[9]; } if (t === 'IDAT') id.push(d); p += 12 + n; }
  const bpp = ct === 6 ? 4 : 3, r = zlib.inflateSync(Buffer.concat(id)), s = W * bpp, o = Buffer.alloc(s * H);
  for (let y = 0; y < H; y++) { const f = r[y * (s + 1)]; for (let x = 0; x < s; x++) { const a = x >= bpp ? o[y * s + x - bpp] : 0, u = y ? o[(y - 1) * s + x] : 0, c = y && x >= bpp ? o[(y - 1) * s + x - bpp] : 0; let v = r[y * (s + 1) + 1 + x]; if (f === 1) v += a; else if (f === 2) v += u; else if (f === 3) v += (a + u) >> 1; else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; } o[y * s + x] = v; } } return { W, H, bpp, o }; }
const CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}iframe,canvas,video,#toasts{visibility:hidden!important}.verse,#verse{display:none!important}`;
const cs = await Promise.all([connect(PORTAS[0], 10), connect(PORTAS[1], 10)]);
for (const c of cs) await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{let s=7;Math.random=()=>(s=(s*16807)%2147483647)/2147483647}` });
const both = f => Promise.all(cs.map(f));
const set = theme => both(async c => { await c.send('Emulation.setDeviceMetricsOverride', { width: 1424, height: 861, deviceScaleFactor: 1, mobile: false }); await c.send('Page.reload'); await sleep(1800);
  await c.ev(`{const s=document.createElement('style');s.textContent=${JSON.stringify(CSS)};document.head.append(s);document.documentElement.dataset.ui='${theme}'};0`); });
const LAY = `JSON.stringify([...document.querySelectorAll('body *')].filter(e=>e.offsetParent!==null||e instanceof SVGElement).map(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return [e.tagName+'.'+(e.className?.baseVal??e.className),...[r.x,r.y,r.width,r.height].map(v=>Math.round(v*100)/100),c.color,c.backgroundColor,c.fontFamily,c.fontSize]}))`;
const rows = [];
async function cmp(name) {
  await sleep(500); console.log(name);
  const [a, b] = await both(async c => Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  fs.writeFileSync(SAIDA + `${name}-orig.png`, a); fs.writeFileSync(SAIDA + `${name}-rust.png`, b);
  const A = png(a), B = png(b); let n = 0, big = 0, mx = 0, box = [9e9, 9e9, 0, 0];
  for (let i = 0; i < A.W * A.H; i++) { let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(A.o[i * A.bpp + k] - B.o[i * B.bpp + k])); if (d) { n++; mx = Math.max(mx, d); if (d > 24) { big++; const x = i % A.W, y = (i - x) / A.W; box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]; } } }
  const [la, lb] = (await both(c => c.ev(LAY))).map(JSON.parse); let ld = Math.abs(la.length - lb.length), ex = []; for (let i = 0; i < Math.min(la.length, lb.length); i++) if (JSON.stringify(la[i]) !== JSON.stringify(lb[i])) { ld++; if (ex.length < 2) ex.push([la[i], lb[i]]); }
  rows.push({ tela: name, 'px diferentes %': +(n / A.W / A.H * 100).toFixed(3), 'px visíveis(>24)': big, max: mx, caixa: big ? box.join(',') : '', elementos: la.length, 'elementos diferentes': ld }); if (ex.length) console.log(name, JSON.stringify(ex));
}
for (const theme of process.argv.slice(2)) {
  await set(theme);
  for (const v of ['lighting', 'wallpaper', 'cooler', 'screen', 'devices']) { await both(c => c.ev(`document.querySelector('.nav-btn[data-view="${v}"]').click();document.documentElement.dataset.ui='${theme}';0`)); await cmp(`${theme}-${v}`); }
  await both(c => c.ev(`document.getElementById('btnSettings').click();0`)); await cmp(`${theme}-ajustes`);
}
kill(); console.table(rows); for (const c of cs) { console.log([...new Set(c.errs)].slice(0, 4)); c.close(); }
process.exit(0);
