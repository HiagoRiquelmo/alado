// O coolerLcd.js original, sem alteração, com o Windows e a tela simulados. node original.cjs <original> <casos.json>
const Module = require('module'), path = require('path'), fs = require('fs'), crypto = require('crypto'); const [, , root, file] = process.argv;
const sha = b => crypto.createHash('sha1').update(b).digest('hex').slice(0, 12), HEAD = 0x5A;
async function one(c) {
  const log = [], cfg = c.cfg; let writes = 0, hidWrites = 0; const chans = new Map(); let next = 100;
  const enc = t => lcd.frame(t), raw = (...b) => Buffer.from(b);
  const answer = (kind, json) => { const ok = `1 200\r\nAckNumber=1\r\n` + (json ? `ContentType=json\r\nContentLength=${json.length}\r\n` : '') + `\r\n${json || ''}`;
    if (kind === 'silent' || kind === 'none') return raw(); if (kind === 'checksum') { const f = Buffer.from(enc('1 200\r\n\r\n')); f[4] ^= 1; return f; } if (kind === 'short') return raw(HEAD, 1, 2, HEAD); if (kind === 'nostatus') return enc('oi tudo bem');
    if (kind === 'half') return enc(ok).subarray(0, 9); if (kind === 'double') return Buffer.concat([enc(ok), enc(ok)]); if (/^\d+$/.test(kind || '')) return enc(`1 ${kind}\r\n\r\n`); return enc(ok); };
  const feed = (h, b) => { const t = b.toString('latin1'), m = b[0] === HEAD && t.match(/POST (\w+)/);
    let r; if (m) { r = m[1] === 'conn' && !cfg.bad.conn ? answer(null, cfg.hello) : answer(cfg.bad[m[1]]); if (cfg.junk) r = Buffer.concat([Buffer.from(cfg.junk, 'hex'), r]); } else if (b.length < 1024) r = answer(cfg.image); else return;
    h.in = Buffer.concat([h.in, r]); };
  const api = {
    CreateFileW: n => { const p = n.slice(4), e = cfg.open[p]; log.push(['open', p]); if (e) { api.err = e; return -1; } const h = next++; chans.set(h, { in: Buffer.alloc(0), p }); return h; }, GetLastError: () => api.err,
    GetCommState: () => true, BuildCommDCBW: () => true, SetCommState: () => true, SetCommTimeouts: () => true, CloseHandle: h => { log.push(['closed', chans.get(h).p]); return true; } };
  api.WriteFile = {}; api.WriteFile.async = (h, b, len, n, _, cb) => { writes++; const d = Buffer.from(b.subarray(0, len)); if (cfg.shortAt === writes) { n[0] = 2; log.push(['w', 'curta']); return setImmediate(cb, null, true); } log.push(['w', len, sha(d)]); n[0] = len; feed(chans.get(h), d); setImmediate(cb, null, true); };
  api.ReadFile = {}; api.ReadFile.async = (h, b, len, n, _, cb) => { const s = chans.get(h), k = Math.min(cfg.slice || 4096, s.in.length); s.in.copy(b, 0, 0, k); s.in = s.in.subarray(k); n[0] = k; setTimeout(cb, k ? 0 : 5, null, true); };
  const koffi = { load: () => ({ func: sig => api[sig.match(/__stdcall (\w+)/)[1]] }) };
  const HID = { HIDAsync: { open: async p => { log.push(['hid', p]); if (cfg.hidOpen) throw new Error(cfg.hidOpen); return { write: async r => { hidWrites++; if (cfg.hidFail === hidWrites) throw new Error('Cannot write to hid device'); log.push(['h', r.length, sha(Buffer.from(r))]); }, close: () => log.push(['hidclosed', p]) }; } }, devicesAsync: async () => cfg.hid.map(([v, p, path]) => ({ vendorId: v, productId: p, path })) };
  const reg = async a => { const k = a[0]; if (/SERIALCOMM/.test(k)) return cfg.ports.map(p => `    \\Device\\USBSER000    REG_SZ    ${p[0]}`).join('\r\n'); if (/Enum\\USB$/.test(k)) return cfg.ports.map(p => `HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Enum\\USB\\${p[1]}&MI_00`).join('\r\n'); return cfg.ports.filter(p => k.includes(p[1])).map(p => `    PortName    REG_SZ    ${p[0]}`).join('\r\n'); };
  const load = Module._load; Module._load = function (r, ...a) { if (r === 'koffi') return koffi; if (r === 'node-hid') return HID; if (r === '../common/winsys') return { regQuery: reg, powershell: async () => ({ ok: true, out: cfg.pnp }), psQuote: s => `'${s}'` }; return load.call(this, r, ...a); };
  const f = path.join(root, 'src/main/coolerLcd.js'), m = new Module(f, module); m.filename = f; m.paths = Module._nodeModulePaths(path.dirname(f)); m._compile(fs.readFileSync(ORIG + '/src/main/coolerLcd.js', 'utf8'), f); const lcd = m.exports;
  const { createI18n } = require(path.join(root, 'src/common/i18n.js')), i = createI18n(cfg.lang || 'pt-BR'); lcd.setTranslator((k, v) => i.t(k, v));
  const s = new lcd.CoolerLcd({ onState: x => log.push(['state', JSON.parse(JSON.stringify(x))]), brightness: 80 }), img = n => Buffer.alloc(n, 0).map((_, i) => (i * 7 + n) & 255);
  for (const [op, v] of c.ops) { let r = null;
    if (op === 'status') r = await s.status({ enabled: v }); if (op === 'ready') { const x = await s.ensure(); r = x ? { width: x.device.width, height: x.device.height } : null; }
    if (op === 'frame') r = await s.frame(img(v)); if (op === 'two') r = await Promise.all([s.frame(img(v)), s.frame(img(v))]); if (op === 'brightness') await s.setBrightness(v); if (op === 'close') await s.close(); log.push(['=', op, r === undefined ? null : JSON.parse(JSON.stringify(r))]); }
  Module._load = load; return { name: c.name, log };
}
const ORIG = process.env.ORIGINAL;
(async () => { const cs = JSON.parse(fs.readFileSync(file)), n = +process.env.PARTE || 0, out = []; for (let i = n; i < cs.length; i += 1) out.push(await one(cs[i])); console.log(JSON.stringify(out)); })();
