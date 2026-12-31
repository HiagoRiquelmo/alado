// Ativação das memórias (src/main/ramSupport.js) com o Windows e a internet simulados: grava cada decisão e pedido.
// uso: electron(como Node) ativacao.cjs <cópia do original> <saída>
const fs = require('fs'), path = require('path'), Module = require('module'), zlib = require('zlib');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p)), load = Module._load; let S;
const winsys = require(path.join(src, 'src/common/winsys.js')), proto = require(path.join(src, 'src/smbus/protocol.js'));
const say = (...a) => S.log.push(a.join(' ')), conn = () => path.join(S.dir, 'smbus.json'), up = () => { S.up = true; fs.writeFileSync(conn(), '{}'); };
const fake = {
  ...winsys, regValue: async () => { say('driver?'); return S.driver; },
  scheduledTask: async n => { say('tarefa?', n === proto.LEGACY_TASK ? 'antiga' : 'própria'); const t = n === proto.LEGACY_TASK ? S.c.legacy : S.c.task; return t ? { command: t.exe || process.execPath, arguments: `"--smbus-helper" "--data-dir=${t.dir || S.dir.toUpperCase()}"` } : null; },
  schtasks: async a => { say('schtasks', a.slice(0, 2).concat(a[2] === proto.LEGACY_TASK ? 'antiga' : 'própria', a.slice(3)).join(' ')); if (a[0] === '/Run' && S.c.run) { if (S.c.run === 'sobe') up(); return { ok: true }; } return { ok: a[0] === '/Delete' && !!S.c.del }; },
  elevate: (exe, a) => { say('eleva', path.basename(exe), a.join(' ').replaceAll(S.dir, 'DADOS').replaceAll(S.res, 'RES').replace(proto.taskName(process.execPath), 'própria')); if (S.c.uac === 'recusa') return { ok: false, error: 'cancelled' }; if (S.c.uac === 'erro') return { ok: false, error: 'ShellExecute 2' }; if (S.c.uac === 'sobe') { S.driver ||= '2.2'; up(); } return { ok: true }; },
  powershell: async () => { say('instala'); if (S.c.inst) return { ok: false, err: S.c.inst === 'vazio' ? '' : S.c.inst }; S.driver = S.c.instVer === undefined ? '2.3' : S.c.instVer; return { ok: true }; }
};
Module._load = function (n, ...r) { return n === '../common/winsys' ? fake : n === '../smbus/protocol' ? { ...proto, probeHelper: async () => { say('sonda', !!S.up); return !!S.up; } } : load.call(this, n, ...r); };
const { RamSupport } = require(path.join(src, 'src/main/ramSupport.js')), i18n = require(path.join(src, 'src/common/i18n.js')).createI18n('pt-BR');
function zip(files) { // [nome, conteúdo, método]
  const parts = [], dir = []; let off = 0;
  for (const [name, data, m] of files) { const n = Buffer.from(name), z = m === 8 ? zlib.deflateRawSync(data) : data, l = Buffer.alloc(30), c = Buffer.alloc(46); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(m, 8); l.writeUInt16LE(n.length, 26); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(m, 10); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42); parts.push(l, n, z); dir.push(c, n); off += 30 + n.length + z.length; }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(off, 16); return Buffer.concat([...parts, d, e]);
}
const good = zip([['PawnIO/', Buffer.alloc(0), 0], ['PawnIO/SmbusPIIX4.bin', Buffer.from('novo amd '.repeat(200)), 8], ['SmbusI801.bin', Buffer.from('intel'), 0], ['LEIA.txt', Buffer.from('x'), 8]]);
const cut = Buffer.from(good); cut.writeUInt32LE(7, cut.readUInt32LE(cut.length - 6)); const odd = zip([['SmbusPIIX4.bin', Buffer.from('a'), 12]]);
const Z = { good, none: zip([['LEIA.txt', Buffer.from('x'), 8]]), bad: Buffer.from('não é zip'), cut, odd }, net = c => async (url, o) => { say('baixa', url, (o && o.headers && o.headers.Accept) || '-'); if (c.offline) throw new Error('sem internet'); const api = url.startsWith('https://api.'), mod = url.includes('Modules'); const status = c.http || 200, body = api ? JSON.stringify({ tag_name: 'v9', assets: c.noAsset ? [{ name: 'x.txt' }] : [{ name: 'fonte.txt', browser_download_url: 'u0' }, { name: mod ? 'Tudo.ZIP' : 'PawnIO_setup.exe', browser_download_url: 'https://baixar/' + (mod ? 'Modules' : 'Setup') }] }) : mod ? Z[c.zip || 'good'] : Buffer.from('MZ'); return { ok: status === 200, status, json: async () => JSON.parse(body), arrayBuffer: async () => Uint8Array.from(Buffer.from(body)).buffer }; };
const T = {}, cases = [];
for (const what of ['enable', 'resume', 'preinstall', 'status', 'remove']) for (const c of [
  {}, { driver: 1, mods: 1 }, { driver: 1, mods: 1, up: 1 }, { driver: 1, mods: 1, dead: 1, uac: 'sobe' }, { driver: 1, mods: 1, task: T, run: 'sobe' }, { driver: 1, mods: 1, task: T, run: 'mudo', uac: 'sobe' }, { driver: 1, mods: 1, task: T, uac: 'sobe' }, { driver: 1, mods: 1, legacy: T, run: 'sobe', del: 1 },
  { driver: 1, mods: 1, task: { exe: 'C:\\Outro\\Alado.exe' }, uac: 'sobe' }, { driver: 1, mods: 1, task: { dir: 'C:\\outra' }, legacy: { exe: 'C:\\Outro\\Alado.exe' }, uac: 'recusa' }, { driver: 1, mods: 1, uac: 'erro' }, { bundle: 1, uac: 'sobe' }, { bundle: 1, uac: 'recusa' }, { bundle: 1, driver: 1, uac: 'sobe' }, { bundle: 1, old: 1, driver: 1, task: T, run: 'sobe' },
  { uac: 'sobe', zip: 'good' }, { instVer: null }, { inst: 'The operation was canceled by the user.' }, { inst: 'vazio' }, { inst: 'Outro erro' }, { http: 404 }, { offline: 1 }, { noAsset: 1 }, { driver: 1, zip: 'none' }, { driver: 1, zip: 'bad' }, { driver: 1, zip: 'cut' }, { driver: 1, zip: 'odd' }, { driver: 1, uac: 'sobe' }]) cases.push({ what, ...c });
(async () => {
  fs.rmSync(out, { recursive: true, force: true }); const results = [], names = d => (fs.existsSync(d) ? fs.readdirSync(d).sort().map(f => f + '=' + fs.readFileSync(path.join(d, f), 'utf8').slice(0, 60)) : []);
  const realNow = Date.now, realTimer = global.setTimeout; let skew = 0; Date.now = () => realNow() + skew; // esperas de 500 ms contadas, sem esperar de verdade
  global.setTimeout = (f, ms, ...a) => { if (ms === 500) { skew += 500; return setImmediate(f); } return realTimer(f, ms, ...a); };
  for (const [i, c] of cases.entries()) {
    const dir = path.join(out, 'node', String(i)), res = path.join(out, 'node', i + '-res'), mods = path.join(dir, 'pawnio/modules'), B = path.join(res, 'pawnio');
    S = { c, dir, res, log: [], driver: c.driver ? '2.2' : null }; fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(res);
    if (c.mods || c.old) { fs.mkdirSync(mods, { recursive: true }); fs.writeFileSync(path.join(mods, 'SmbusPIIX4.bin'), 'velho'); }
    if (c.bundle) { fs.mkdirSync(path.join(B, 'modules'), { recursive: true }); for (const f of ['SmbusPIIX4.bin', 'SmbusI801.bin', 'VERSION.txt']) fs.writeFileSync(path.join(B, 'modules', f), 'embutido ' + f); fs.writeFileSync(path.join(B, 'PawnIO_setup.exe'), 'MZ'); }
    if (c.up) up(); if (c.dead) fs.writeFileSync(conn(), '{}'); Object.defineProperty(process, 'resourcesPath', { value: res, configurable: true, writable: true }); if (process.resourcesPath !== res) throw new Error('resourcesPath');
    const r = new RamSupport({ app: { isPackaged: true }, net: { fetch: net(c) }, dataDir: dir, t: i18n.t, onStatus: s => say('estado', JSON.stringify(s)) });
    let v = c.what === 'enable' ? await r.enable() : c.what === 'resume' ? await r.resumeHelper() : c.what === 'preinstall' ? await r.preinstall(B) : c.what === 'status' ? await r.status() : await r.removeTask();
    v = JSON.parse(JSON.stringify(v ?? null)); if (c.what === 'status') S.log.sort();
    results.push({ value: v, log: S.log, files: names(mods), conn: fs.existsSync(conn()) });
  }
  const args = [['x', '--smbus-helper', '--data-dir=D:\\da dos', '--register-task', '--install-driver=C:\\a b\\p.exe'], ['--smbus-helper'], ['nada'], ['--data-dir=', '--smbus-helper']];
  const pure = { args: args.map(a => ({ a, r: (r => r && { dataDir: r.dataDir, register: r.register, installDriver: r.installDriver, taskArgs: r.taskArgs })(proto.parseHelperArgs(['exe', ...a], 'X')) })), names: ['C:\\Users\\Pessoa\\AppData\\Local\\Programs\\Alado\\Alado.exe', 'c:\\Ação\\ÁLADO.exe', 'D:/a/../b.exe'].map(n => [n, proto.taskName(n)]), helperArgs: [proto.helperArgs([], 'D:\\d', true, 'C:\\p.exe'), proto.helperArgs([], 'D:\\d', false)] };
  fs.writeFileSync(path.join(out, 'casos.json'), JSON.stringify({ cases, results, pure, zips: Object.fromEntries(Object.entries(Z).map(([k, v]) => [k, [...v]])) })); console.log(cases.length, 'casos'); process.exit(0);
})();
