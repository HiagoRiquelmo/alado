import { MusicEngine } from '../../src/renderer/js/music/engine.js';
const ctx = new AudioContext();
const bus = ctx.createGain();
// bumbo: senoide com queda de altura e volume, a cada 0,5 s (120 BPM); chimbal: ruído curto no contratempo
const t0 = ctx.currentTime + 0.2;
const noise = ctx.createBuffer(1, ctx.sampleRate * 0.05, ctx.sampleRate); const nd = noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.01));
for (let b = 0; b < 40; b++) {
  const t = t0 + b * 0.5, o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.08);
  g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
  o.connect(g).connect(bus); o.start(t); o.stop(t + 0.4);
  const h = ctx.createBufferSource(), hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
  h.buffer = noise; h.connect(hp).connect(bus); h.start(t + 0.25);
}
const eng = new MusicEngine(ctx, bus);
let wakes = 0; eng.onWake(() => wakes++);
const px = [0, 0, 0];
const tick = setInterval(() => { const re = eng.state({ pulseIntensity: 50 }); if (re) re.render(0.5, px); }, 16);
setTimeout(async () => {
  await eng.ready;
  clearInterval(tick);
  const b = eng.brain, s = b?.stats || {};
  console.log(`modo: ${eng.mode} | taxa ${ctx.sampleRate} Hz | registros ${s.records} | bumbos ${s.kicks} | chimbais ${s.hats} | batidas previstas ${s.predicted}`);
  console.log(`BPM ${b?.rhythm.bpm.toFixed(1)} | confiança ${b?.rhythm.conf.toFixed(2)} | prevendo ${b?.predicting} | envios acordados ${wakes} | cor no meio da fita ${px.map(Math.round)}`);
  console.log(`info: ${JSON.stringify(eng.info)}`);
  const ok = eng.mode === 'worklet' && s.kicks >= 20 && Math.abs(b.rhythm.bpm - 120) < 2;
  console.log(ok ? 'FIM ok' : 'FIM ERRO');
}, 16000);
