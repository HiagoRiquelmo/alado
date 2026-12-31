// Captura original (dxgiCapture.js, sem alteração) e a nova ao mesmo tempo, na mesma tela. Só contas e resultado: nada é gravado.
// ELECTRON_RUN_AS_NODE=1 electron captura.cjs <cópia do original> <teste_captura.exe> <fps>
const { EventEmitter } = require('events'), { spawn } = require('child_process'), path = require('path'), crypto = require('crypto');
const [, , copia, exe, fps] = process.argv, SEG = 9, A = [], B = []; const port = process.parentPort = new EventEmitter(), rx = new EventEmitter();
rx.start = rx.close = () => {}; rx.postMessage = f => A.push({ t: Date.now(), w: f.w, h: f.h, d: Buffer.from(f.data) }); port.postMessage = m => console.log('original:', JSON.stringify(m));
require(path.join(copia, 'src/capture/dxgiCapture.js'));
const mv = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'movimento.ps1'), '-Mover', '6', '-Parar', '7'], { stdio: 'inherit' });
setTimeout(() => {
  const p = spawn(exe, [fps, String(SEG)], { stdio: ['ignore', 'pipe', 'inherit'] }), q = []; p.stdout.on('data', b => q.push(b));
  port.emit('message', { data: { type: 'direct' }, ports: [rx] }); port.emit('message', { data: { type: 'start', fps: +fps }, ports: [] });
  p.on('close', () => {
    port.emit('message', { data: { type: 'stop' }, ports: [] }); const b = Buffer.concat(q); for (let o = 0; o < b.length;) { const w = b.readUInt32LE(o), h = b.readUInt32LE(o + 4), n = w * h * 4; B.push({ t: b.readDoubleLE(o + 8), w, h, d: b.subarray(o + 16, o + 16 + n) }); o += 16 + n; }
    const H = f => crypto.createHash('sha1').update(f.d).digest('hex'), ha = new Set(A.map(H)), hb = new Set(B.map(H)), both = [...hb].filter(x => ha.has(x)).length, x = A.at(-1), y = B.at(-1);
    let mx = 0, n = 0; for (let i = 0; i < x.d.length; i++) { const d = Math.abs(x.d[i] - y.d[i]); if (d) n++; mx = Math.max(mx, d); }
    // o último quadro de cada uma existe na outra? E quanto a tela ainda mudava nos 2 s finais, quando a janelinha está parada?
    const fim = Math.min(x.t, y.t), acha = (f, L) => { const h = H(f), m = L.filter(g => H(g) === h).at(-1); return m ? 'igual a um da outra, ' + Math.round(m.t - f.t) + ' ms' : 'sem igual'; };
    console.log('  fim: original', acha(x, B), '| novo', acha(y, A), '| novo termina', Math.round(y.t - x.t), 'ms depois | quadros nos 2 s finais', A.filter(g => g.t > fim - 2000).length, '/', B.filter(g => g.t > fim - 2000).length);
    let pior = 0; for (const g of B.filter(g => g.t > fim - 2000 && g.t < fim - 100)) { let m = 255; for (const o of A.filter(o => Math.abs(o.t - g.t) < 60)) { let d = 0; for (let i = 0; i < g.d.length; i++) d = Math.max(d, Math.abs(g.d[i] - o.d[i])); m = Math.min(m, d); } pior = Math.max(pior, m); } console.log('  2 s finais: maior diferença entre cada quadro do novo e o mais parecido do original (±60 ms):', pior);
    const rate = L => { const g = L.slice(1).map((f, i) => f.t - L[i].t).filter(g => g < 60).sort((a, b) => a - b); return `${(1000 / (g.reduce((a, b) => a + b, 0) / g.length)).toFixed(1)}/s (mediana ${g[g.length >> 1].toFixed(1)} ms)`; };
    console.log(`fps ${fps}: quadros ${A.length} / ${B.length}, ritmo ${rate(A)} / ${rate(B)}, imagens distintas ${ha.size} / ${hb.size}, iguais nas duas ${both}; última (tela parada): ${x.w}x${x.h} / ${y.w}x${y.h}, ${n} bytes diferentes, máx ${mx}`); process.exit(0);
  });
}, 1500);
