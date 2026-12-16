// Bancada do motor musical novo (sem hardware, sem navegador): gera uma música sintética com gabarito conhecido
// (batidas, caixas, trechos, subida, drop) e mede o motor: acerto dos ataques, andamento, previsão da batida,
// trechos, emoção por trecho e custo de processamento.
// Uso: node scripts/bancada-musical.mjs
import { Core, REC } from '../src/renderer/js/music/core.js';
import { MusicBrain, LEAD_MS } from '../src/renderer/js/music/engine.js';

const SR = 48000, BPM = 124, BEAT = 60 / BPM;
// roteiro: [início, fim, nome]
const PARTS = [[0, 16, 'A: verso menor, calmo'], [16, 28, 'B: refrão maior, guitarra distorcida'], [28, 32, 'subida'], [32, 46, 'drop'], [46, 48, 'silêncio']];
const DUR = 48;

let seed = 1; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const out = new Float32Array(DUR * SR);
const add = (t0, fn, len) => { const i0 = Math.round(t0 * SR), n = Math.round(len * SR); for (let i = 0; i < n && i0 + i < out.length; i++) out[i0 + i] += fn(i / SR); };
const kick = t0 => { let ph = 0; add(t0, t => { ph += 2 * Math.PI * (48 + 100 * Math.exp(-t / 0.03)) / SR; return Math.sin(ph) * Math.exp(-t / 0.22) * 0.9; }, 0.5); };
const snare = (t0, g = 1) => { let lp = 0; add(t0, t => { const n = rnd(); lp += (n - lp) * 0.15; return ((n - lp) * 0.45 * Math.exp(-t / 0.11) + Math.sin(2 * Math.PI * 185 * t) * 0.3 * Math.exp(-t / 0.06)) * g; }, 0.35); };
const hat = (t0, g = 1) => { let p = 0; add(t0, t => { const n = rnd(), h = n - p; p = n; return h * 0.12 * Math.exp(-t / 0.025) * g; }, 0.12); };
const note = (t0, len, midi, amp, dist = 0) => {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  add(t0, t => {
    let s = 0; for (let k = 1; k <= 8; k++) s += Math.sin(2 * Math.PI * f * k * t) / k;
    const env = Math.min(1, t / 0.01) * Math.min(1, (len - t) / 0.05);
    return (dist ? Math.tanh(dist * s) / Math.tanh(dist) : s) * amp * env;
  }, len);
};
const chord = (t0, len, root, minor, amp, dist = 0) => { for (const iv of [0, minor ? 3 : 4, 7]) note(t0, len, root + iv, amp, dist); note(t0, len, root - 12, amp * 1.2); };

const truth = { kicks: [], snares: [], beats: [] };
// A: Lá menor – Fá – Dó – Sol (menor), bumbo nos 4 tempos, caixa no 2 e 4, chimbal em colcheias
const progA = [[57, true], [62, true], [64, true], [57, true]]; // Lá menor – Ré menor – Mi menor – Lá menor
const progB = [[60, false], [67, false], [62, false], [69, false]]; // B: maiores, guitarra distorcida
for (let b = 0; b * BEAT < 46; b++) {
  const t = b * BEAT; truth.beats.push(t);
  const inA = t < 16, inB = t >= 16 && t < 28, inBuild = t >= 28 && t < 32, inDrop = t >= 32;
  if (!inBuild) { kick(t); truth.kicks.push(t); }
  if (!inBuild && b % 2 === 1) { snare(t, inA ? 0.7 : 1); truth.snares.push(t); }
  if (!inBuild) { hat(t + BEAT / 2, inA ? 0.6 : 1); if (!inA) { hat(t, 0.7); hat(t + BEAT / 4, 0.5); hat(t + 3 * BEAT / 4, 0.5); } }
  if (b % 4 === 0) {
    const bar = Math.floor(b / 4);
    if (inA) { const [r, m] = progA[bar % 4]; chord(t, BEAT * 4, r, m, 0.022); }
    if (inB || inDrop) { const [r, m] = progB[bar % 4]; chord(t, BEAT * 4, r, m, inDrop ? 0.034 : 0.032, 4); }
  }
  if (inB && b % 2 === 0) note(t, BEAT * 0.9, 76 + ((b / 2) % 4) * 2, 0.03, 6);  // melodia distorcida
}
// prato de ataque na entrada do refrão e do drop
for (const t0 of [Math.ceil(16 / BEAT) * BEAT, 32]) { let p = 0; add(t0, t => { const n = rnd(), h = n - p; p = n; return h * 0.25 * Math.exp(-t / 0.8); }, 2.5); }
// subida: caixa acelerando (colcheias → semicolcheias → fusas), ruído subindo
for (let t = 28; t < 32; ) { const x = (t - 28) / 4; snare(t, 0.4 + 0.6 * x); truth.snares.push(t); t += x < 0.5 ? BEAT / 2 : x < 0.8 ? BEAT / 4 : BEAT / 8; }
add(28, t => rnd() * 0.12 * Math.pow(t / 4, 2), 4);
// drop: grave pesado
for (let t = 32; t < 46; t += BEAT) note(t, BEAT * 0.8, 33, 0.18);
for (let i = 46 * SR; i < out.length; i++) out[i] = 0;
let peak = 0; for (const v of out) peak = Math.max(peak, Math.abs(v)); for (let i = 0; i < out.length; i++) out[i] *= 0.7 / peak;

// ------------------------------------------------ roda o motor como no app (blocos de 128 amostras)
const core = new Core(SR);
// relógio simulado: o "agora" do motor é o tempo do áudio (como se tocasse em tempo real)
let simNow = 0;
globalThis.performance = { now: () => simNow };
const realSetTimeout = globalThis.setTimeout; globalThis.setTimeout = () => 0;
const brain = new MusicBrain(core.hopSec);
if (process.env.CLS) core.onClassify = (w, k, s, h) => {
  const ph = (w.t0 % BEAT) / BEAT, isSn = truth.snares.some(x => Math.abs(x - w.t0) < 0.03), isK = truth.kicks.some(x => Math.abs(x - w.t0) < 0.03);
  if (w.t0 > +process.env.CLS && w.t0 < +process.env.CLS + 4) console.log('cls', w.t0.toFixed(3), 'ph', ph.toFixed(2), 'real', (isK ? 'K' : '') + (isSn ? 'S' : ''), '→', (k ? 'K' : '') + (s ? 'S' : '') + (h ? 'H' : ''), 'mK', w.mK.toFixed(2), 'mB', w.mB.toFixed(2), 'mC', w.mC.toFixed(2), 'mH', w.mH.toFixed(2), 'rC', w.rC.toFixed(2));
};
brain.schedule = () => {};
if (process.env.NOV) brain.scene.onNovelty = (A, B, dev, nov) => { const t = simNow / 1000; if (t > +process.env.NOV && t < +process.env.NOV + 3) console.log('nov', t.toFixed(2), nov.toFixed(2), 'thr', (brain.scene.novM + 2.2 * brain.scene.novD).toFixed(2), Array.from(brain.scene.z).map(v => v.toFixed(1)).join(' ')); };  // o agendador usa timers de verdade; aqui a previsão é conferida direto no ritmo

const det = { kicks: [], snares: [], hats: [] };
const buf = new Float32Array(REC * 4); let n = 0, harm = null;
let coreMs = 0, brainMs = 0;
core.onHop = (r, h) => {
  const ev = r[1];
  if (process.env.AT && Math.abs(r[0] - +process.env.AT) < (+process.env.ATW || 0.06)) console.log('hop', r[0].toFixed(4), 'ev', ev, 'oK', r[6].toFixed(2), 'oS', r[7].toFixed(2), 'oH', r[8].toFixed(2), 'all', r[9].toFixed(2), 'db', r[10].toFixed(1), 'low', r[13].toFixed(1));
  const te = r[0] - r[34]; if (ev & 1) det.kicks.push(te); if (ev & 2) det.snares.push(te); if (ev & 4) det.hats.push(te);
  buf.set(r, n * REC); n++; if (h) harm = Float32Array.from(h);
};
const timeline = [], predErr = [], sections = [];
const origSchedule = brain.expr.schedule.bind(brain.expr);
brain.expr.schedule = (t, kind) => { sections.push({ at: simNow / 1000, fire: t / 1000, kind, conf: brain.rhythm.conf }); origSchedule(t, kind); };
let beatI = 0, lastSample = -1;
const block = new Float32Array(128);
const clock = () => Number(process.hrtime.bigint()) / 1e6;
for (let i = 0; i + 128 <= out.length; i += 128) {
  block.set(out.subarray(i, i + 128));
  const t0 = clock(); core.push(block); coreMs += clock() - t0;
  simNow = (i + 128) / SR * 1000;
  if (n) { const t1 = clock(); brain.ingest(buf, n, harm, simNow); brainMs += clock() - t1; n = 0; harm = null; }
  // previsão: 150 ms antes de cada batida real, onde o motor diz que ela vai cair?
  while (beatI < truth.beats.length && truth.beats[beatI] * 1000 - 150 <= simNow) {
    const tb = truth.beats[beatI] * 1000, nb = brain.rhythm.next(simNow);
    if (nb && brain.rhythm.conf > 0.5 && (tb < 28000 || tb >= 32000)) predErr.push({ t: tb / 1000, err: nb.t - tb });
    beatI++;
  }
  const sec = Math.floor(simNow / 500);
  if (sec !== lastSample) {
    lastSample = sec;
    const t1 = clock(); brain.state({ pulseIntensity: 50 }, simNow); brainMs += clock() - t1;
    const s = brain.scene;
    timeline.push({ ref: brain.rhythm.ref, per: brain.rhythm.period, hit: brain.rhythm.hit, peaky: brain.rhythm.peaky, nov: s.novelty, novM: s.novM, novD: s.novD, t: simNow / 1000, bpm: brain.rhythm.bpm, conf: brain.rhythm.conf, v: s.axes().valence, a: s.axes().agitation, e: s.energy, build: s.buildup, key: s.key });
  }
}
globalThis.setTimeout = realSetTimeout;

// ------------------------------------------------ relatório
const match = (got, want, tol) => {
  let hit = 0; const offs = []; const used = new Set();
  for (const w of want) { let best = -1, bd = tol; got.forEach((g, j) => { const d = Math.abs(g - w); if (!used.has(j) && d <= bd) { bd = d; best = j; } }); if (best >= 0) { used.add(best); hit++; offs.push((got[best] - w) * 1000); } }
  offs.sort((a, b) => a - b);
  return { recall: hit / want.length, precision: got.length ? hit / got.length : 0, median: offs[offs.length >> 1] || 0 };
};
const pct = x => `${Math.round(x * 100)}%`;
const k = match(det.kicks, truth.kicks, 0.03), s = match(det.snares, truth.snares, 0.03);
console.log('\n=== ATAQUES (tolerância ±30 ms) ===');
console.log(`bumbo   acerto ${pct(k.recall)}  precisão ${pct(k.precision)}  atraso mediano ${k.median.toFixed(1)} ms (detectados ${det.kicks.length}, reais ${truth.kicks.length})`);
console.log(`caixa   acerto ${pct(s.recall)}  precisão ${pct(s.precision)}  atraso mediano ${s.median.toFixed(1)} ms (detectados ${det.snares.length}, reais ${truth.snares.length})`);
console.log(`chimbal detectados ${det.hats.length}`);

console.log('\n=== ANDAMENTO E PREVISÃO ===');
const lock = timeline.find(x => x.conf > 0.5);
console.log(`real ${BPM} BPM | travou em ${lock ? lock.t.toFixed(1) + ' s' : 'nunca'} | BPM no fim do drop ${timeline.filter(x => x.t > 40 && x.t < 46).map(x => x.bpm.toFixed(1)).slice(-1)[0]}`);
if (predErr.length) {
  const e = predErr.map(x => Math.abs(x.err)).sort((a, b) => a - b);
  console.log(`previsão da próxima batida (150 ms antes): ${predErr.length} batidas, erro mediano ${e[e.length >> 1].toFixed(1)} ms, 90% ≤ ${e[Math.floor(e.length * 0.9)].toFixed(1)} ms`);
  console.log(`  → o pulso sai ${LEAD_MS} ms antes da batida prevista para compensar o caminho até o LED`);
}

console.log('\n=== TRECHOS ===');
for (const x of sections) console.log(`${x.kind.padEnd(8)} detectado em ${x.at.toFixed(2)} s → cor troca em ${x.fire.toFixed(2)} s (ritmo ${x.conf.toFixed(2)})`);
console.log('(reais: trecho em 16,0 s, subida 28–32 s, drop em 32,0 s, silêncio em 46 s)');

console.log('\n=== EMOÇÃO POR TRECHO (média da segunda metade de cada trecho) ===');
for (const [a, b, name] of PARTS) {
  const xs = timeline.filter(x => x.t >= (a + b) / 2 && x.t < b);
  if (!xs.length) continue;
  const m = f => xs.reduce((s, x) => s + x[f], 0) / xs.length;
  console.log(`${name.padEnd(38)} Triste↔Alegre ${m('v').toFixed(2)}  Calmo↔Raiva ${m('a').toFixed(2)}  energia ${m('e').toFixed(2)}  subida ${m('build').toFixed(2)}  tom ${xs[xs.length - 1].key || '—'}`);
}

console.log('\n=== CUSTO ===');
const audioS = DUR;
console.log(`núcleo (thread de áudio): ${(coreMs / audioS).toFixed(2)} ms por segundo de música = ${(coreMs / audioS / 10).toFixed(2)}% de um núcleo`);
console.log(`cérebro (thread principal): ${(brainMs / audioS).toFixed(2)} ms por segundo de música`);
const xsLed = new Float32Array(300).map((_, i) => i / 300), px = [0, 0, 0];
let t2 = clock(); for (let f = 0; f < 600; f++) { const ex = brain.state({ pulseIntensity: 50 }, 46000 + f * 16); for (let i = 0; i < 300; i++) ex.render(xsLed[i], px); }
console.log(`expressão: 300 LEDs a 60 quadros/s = ${((clock() - t2) / 10).toFixed(2)} ms por segundo`);
console.log(`registros processados: ${brain.stats.records}`);

if (process.env.DEBUG) {
  const fk = det.kicks.filter(g => !truth.kicks.some(w => Math.abs(g - w) < 0.03));
  console.log('bumbos falsos (fase na batida):', fk.slice(0, 40).map(g => ((g % BEAT) / BEAT).toFixed(2) + '@' + g.toFixed(2)).join(' '));
  for (const x of timeline.filter((_, i) => i % 2 === 0)) console.log(x.t.toFixed(1), 'bpm', x.bpm.toFixed(1), 'hit', x.hit.toFixed(2), 'peaky', x.peaky.toFixed(2), 'conf', x.conf.toFixed(2), 'refPh', (((x.ref / 1000) % BEAT) / BEAT).toFixed(2), 'per', x.per.toFixed(1), 'nov', x.nov.toFixed(2), 'thr', (x.novM + 2.4 * x.novD).toFixed(2));
}
