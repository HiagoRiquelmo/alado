// MOTOR MUSICAL (novo, refeito do zero) — ponto de entrada
//
//   som do PC ─► [worklet.js + core.js]  thread de áudio: análise a cada ~5 ms
//                     │ registros (na hora, se houve ataque)
//                     ▼
//               [MusicBrain]  thread principal
//                 rhythm.js      andamento, fase, compasso, previsão da batida
//                 scene.js       trechos, subida, drop, emoção (fatias de 0,25 s)
//                 expression.js  camadas de luz → cor de cada LED
//                     │ wake(): batida, caixa, troca de trecho
//                     ▼
//               screenSource.js manda aos dispositivos NA HORA (sem esperar o quadro seguinte)
//
// Agendador de batidas: com o ritmo firme, o pulso do bumbo é disparado LEAD_MS antes da batida prevista, para
// compensar o caminho até o LED (captura do Chromium, envio, dispositivo). Bumbos fora do tempo previsto
// (contratempo, virada) disparam na hora em que são detectados.
//
// Interface para o resto do app (igual ao motor anterior no que importa): bands, peaks, info, state(p) → objeto
// com render(x, out) e presence, destroy(). Novidade: onWake(fn), chamado quando algo deve ir aos LEDs agora.
import { Core, REC, EV_KICK, EV_SNARE, EV_HAT, EV_ONSET, MIXER_BANDS } from './core.js';
import { Rhythm } from './rhythm.js';
import { Scene } from './scene.js';
import { Expression } from './expression.js';
import { clamp } from './palette.js';

/** Antecipação do pulso em relação à batida prevista (ms). Ajuste fino depois da medição com faixa de cliques. */
export const LEAD_MS = 30;
const PREDICT_CONF = 0.5;
/** A análise enxerga o ataque ~8 ms depois de ele começar (posição na janela da FFT + subida até o limiar). */
const DETECT_MS = 8;
const ema = (prev, next, dt, tau) => prev + (next - prev) * (1 - Math.exp(-dt / tau));

/** Toda a lógica do motor, sem nada de Web Audio (testável no Node). */
export class MusicBrain {
  constructor(hopSec) {
    this.hopSec = hopSec; this.hopMs = hopSec * 1000;
    this.rhythm = new Rhythm(hopSec);
    this.scene = new Scene();
    this.expr = new Expression();
    this.wakers = [];
    this.presence = 0; this.lastIngest = 0; this.sinceTempo = 0;
    this.kickAvg = 0.6; this.loudRel = 0.5;
    this.firedBeat = null; this.firedIdx = -Infinity; this.beatTimer = 0; this.predicting = false;
    this.bands = new Float32Array(MIXER_BANDS); this.peaks = new Float32Array(MIXER_BANDS); this.peakHold = new Float64Array(MIXER_BANDS);
    this.bandAvg = new Float32Array(MIXER_BANDS).fill(-60); this.bandDev = new Float32Array(MIXER_BANDS).fill(6);
    this.bandsReadAt = 0;
    this.stats = { records: 0, kicks: 0, snares: 0, hats: 0, predicted: 0, sections: 0, drops: 0 };
    this.info = { level: 0, silent: true };
  }

  onWake(fn) { this.wakers.push(fn); }
  wake(now) { for (const fn of this.wakers) fn(now); }

  /** Registros da análise. buf: Float32Array com n registros; arrival: ms em que chegaram (o último é "agora"). */
  ingest(buf, n, harm, arrival) {
    let urgent = false;
    for (let i = 0; i < n; i++) {
      const r = buf.subarray(i * REC, (i + 1) * REC), t = arrival - (n - 1 - i) * this.hopMs;
      if (this.handle(r, t)) urgent = true;
    }
    if (harm) {
      // troca de acorde (quanto o cromagrama mudou): marca o tempo forte do compasso. A janela longa da harmonia
      // olha ~90 ms para trás.
      const prev = this.scene.chordC;
      let ch = 0; for (let i = 0; i < 12; i++) { const d = harm[1 + i] - prev[i]; if (d > 0) ch += d; }
      this.rhythm.harmony(arrival - 90, ch);
      this.scene.addHarm(harm); this.expr.melody(harm[13], harm[14]);
    }
    this.lastIngest = arrival;
    this.schedule(arrival);
    if (urgent) this.wake(arrival);
  }

  handle(r, tHop) {
    let t = tHop;
    const sc = this.scene, rh = this.rhythm, ex = this.expr, ev = r[1];
    this.stats.records++;
    rh.push(r[6] + 0.5 * r[7] + 0.25 * r[9], t - DETECT_MS);
    sc.addRecord(r);
    // nível de grave do último ~1 s em POTÊNCIA (a média em dB fica muito abaixo do pico de cada bumbo e qualquer
    // bumbo parecia um salto)
    const lp = Math.pow(10, r[13] / 10);
    this.lowPow = this.lowPow === undefined ? lp : this.lowPow + (lp - this.lowPow) * (1 - Math.exp(-this.hopSec / 1.0));
    this.loudRel = clamp(0.5 + (r[10] - sc.loudLong) / 12);
    let urgent = false;
    if (ev) {
      t -= r[34] * 1000 + DETECT_MS; // o ataque começou antes: a análise o vê ~8 ms depois e confirma o instrumento ~10 ms depois
      if (ev & EV_KICK) {
        this.stats.kicks++;
        rh.onset(t, r[2], true, false);
        this.kickAvg += (0.5 + 0.5 * r[2] - this.kickAvg) * 0.2;
        sc.kickCheck(t, r[13], 10 * Math.log10(this.lowPow + 1e-12));
        // com previsão ativa, o bumbo que cai na batida já foi disparado antes; fora dela (contratempo), dispara já
        const onGrid = this.predicting && this.firedBeat !== null && Math.abs(t - this.firedBeat) < 90;
        if (!onGrid && ex.kick(t, 0.5 + 0.5 * r[2])) urgent = true;
      }
      if (ev & EV_SNARE) { this.stats.snares++; rh.onset(t, r[3], false, true); if (ex.snare(t, 0.5 + 0.5 * r[3])) urgent = true; }
      if (ev & EV_HAT) { this.stats.hats++; ex.hat(t, 0.4 + 0.6 * r[4]); }
      if ((ev & EV_ONSET) && !(ev & (EV_KICK | EV_SNARE))) rh.onset(t, r[5], false, false);
    }
    if (performance.now() - this.bandsReadAt < 1000) this.updateBands(r, tHop);
    sc.tick(this.hopSec, rh, tHop);
    // eventos da cena (trecho, drop, música nova) vão para a expressão na hora em que surgem
    if (sc.events.length) {
      for (const e of sc.events) {
        ex.schedule(e.t, e.type);
        if (e.type === 'section') this.stats.sections++;
        if (e.type === 'drop') this.stats.drops++;
        if (e.type === 'song') { rh.reset(); this.firedIdx = -Infinity; }
        // acorda no instante da troca para ela sair no tempo forte, não no quadro seguinte
        const wait = e.t - tHop;
        if (wait > 1) setTimeout(() => this.wake(performance.now()), wait); else urgent = true;
      }
      sc.events.length = 0;
    }
    this.sinceTempo += this.hopSec;
    if (this.sinceTempo >= 0.5) { this.sinceTempo = 0; rh.update(); }
    return urgent;
  }

  /** Agenda o pulso da próxima batida prevista (LEAD_MS antes dela). */
  schedule(now) {
    const rh = this.rhythm;
    this.predicting = rh.conf > PREDICT_CONF && rh.hit > 0.5 && this.scene.quietFor === 0;
    if (!this.predicting) { clearTimeout(this.beatTimer); this.beatTimer = 0; this.nextFire = 0; return; }
    let nb = rh.next(now + LEAD_MS);
    if (!nb) return;
    if (nb.idx <= this.firedIdx) nb = rh.next(rh.timeOf(this.firedIdx) + rh.period * 0.5); // essa já foi
    if (!nb) return;
    const fireAt = nb.t - LEAD_MS;
    if (this.nextFire && Math.abs(this.nextFire - fireAt) < 15) return; // já agendada
    clearTimeout(this.beatTimer);
    this.nextFire = fireAt; this.nextBeat = nb.t; this.nextIdx = nb.idx;
    this.beatTimer = setTimeout(() => {
      this.beatTimer = 0; this.nextFire = 0;
      if (!this.predicting) return;
      const t = performance.now();
      // força: média dos bumbos recentes vezes a presença dele nas batidas (trecho sem bumbo = pulso some)
      this.firedIdx = this.nextIdx;
      if (this.expr.kick(t, this.kickAvg * clamp(rh.hit * 1.3))) { this.firedBeat = this.nextBeat; this.stats.predicted++; this.wake(t); }
      this.schedule(t);
    }, Math.max(0, fireAt - performance.now()));
  }

  /** Faixas do mixer (0..1): sobe na hora, desce suave; o teto segura 0,6 s e cai. */
  updateBands(r, now) {
    const quiet = this.scene.quietFor > 1.2;
    for (let b = 0; b < MIXER_BANDS; b++) {
      const f = 45 * Math.pow(12000 / 45, (b + 0.5) / MIXER_BANDS);
      const dbT = r[18 + b] + 3 * Math.log2(f / 200) + 6;
      const abs = clamp((dbT + 78) / 52);
      this.bandAvg[b] += (dbT - this.bandAvg[b]) * 0.003;
      this.bandDev[b] += (Math.abs(dbT - this.bandAvg[b]) - this.bandDev[b]) * 0.003;
      const rel = clamp(0.5 + (dbT - this.bandAvg[b]) / (4 * this.bandDev[b] + 6));
      const v = quiet ? 0 : clamp(0.18 * rel + 0.95 * abs - 0.04);
      this.bands[b] = v > this.bands[b] ? v : Math.max(v, this.bands[b] - 0.015);
      if (this.bands[b] >= this.peaks[b]) { this.peaks[b] = this.bands[b]; this.peakHold[b] = now + 600; }
      else if (now > this.peakHold[b]) this.peaks[b] = Math.max(this.bands[b], this.peaks[b] - 0.005);
    }
  }

  /** p: ajustes do efeito (pulseIntensity, biasValence, biasEnergy). Devolve o objeto que pinta os LEDs. */
  state(p = {}, now = performance.now()) {
    const sc = this.scene;
    const stale = now - this.lastIngest > 400; // análise parada (aba de áudio caiu)
    const live = !stale && sc.quietFor < 1.2 && sc.musicTime > 0;
    const dt = this.lastState ? Math.min(0.2, (now - this.lastState) / 1000) : 0; this.lastState = now;
    this.presence = ema(this.presence, live ? 1 : 0, dt, live ? 0.3 : 0.8);
    const ax = sc.axes({ valence: +p.biasValence || 0, agitation: +p.biasEnergy || 0 });
    const ex = this.expr.frame(now, {
      valence: ax.valence, agitation: ax.agitation, energy: ax.energy, conf: sc.conf,
      level: sc.level, buildup: sc.buildup, loudRel: live ? this.loudRel : 0
    }, p);
    ex.presence = this.presence;
    this.info = {
      level: this.presence * clamp(this.loudRel), silent: this.presence < 0.2,
      valence: ax.valence, agitation: ax.agitation, key: sc.key,
      palette: ex.palette(), beat: ex.pulse > 0.2,
      bpm: this.rhythm.conf > 0.3 ? Math.round(this.rhythm.bpm) : 0, locked: this.predicting,
      section: sc.section, buildup: sc.buildup > 0.4, drop: ex.dropGlow > 0.3
    };
    return ex;
  }
}

/** Liga o motor a um nó de áudio do navegador (AudioWorklet; reserva: ScriptProcessor na thread principal). */
export class MusicEngine {
  constructor(ctx, source) {
    this.ctx = ctx; this.source = source; this.dead = false;
    this.brain = null; this.wakers = [];
    this.ready = this.start().catch(e => console.warn('[motor musical]', e));
  }

  async start() {
    const ctx = this.ctx;
    this.sink = ctx.createGain(); this.sink.gain.value = 0; this.sink.connect(ctx.destination);
    try {
      await ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
      if (this.dead) return;
      const node = this.node = new AudioWorkletNode(ctx, 'alado-music', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const hop = ctx.sampleRate > 64000 ? 512 : 256;
      this.brain = this.makeBrain(hop / ctx.sampleRate);
      node.port.onmessage = e => { const d = e.data; this.brain.ingest(d.r, d.n, d.h, performance.now()); };
      this.source.connect(node); node.connect(this.sink);
      this.mode = 'worklet';
    } catch (err) {
      // reserva: mesma análise na thread principal (blocos de 256 amostras)
      console.warn('[motor musical] AudioWorklet indisponível, usando a reserva:', err?.message || err);
      if (this.dead) return;
      const core = new Core(ctx.sampleRate);
      this.brain = this.makeBrain(core.hopSec);
      const buf = new Float32Array(REC * 64); let n = 0, harm = null;
      core.onHop = (r, h) => { if (n < 64) { buf.set(r, n * REC); n++; } if (h) harm = Float32Array.from(h); };
      const sp = this.node = ctx.createScriptProcessor(256, 2, 1);
      const mono = new Float32Array(256);
      sp.onaudioprocess = e => {
        const a = e.inputBuffer.getChannelData(0), b = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : a;
        for (let i = 0; i < a.length; i++) mono[i] = 0.5 * (a[i] + b[i]);
        core.push(mono.length === a.length ? mono : mono.subarray(0, a.length));
        if (n) { this.brain.ingest(buf, n, harm, performance.now()); n = 0; harm = null; }
      };
      this.source.connect(sp); sp.connect(this.sink);
      this.mode = 'script';
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  makeBrain(hopSec) {
    const b = new MusicBrain(hopSec);
    for (const fn of this.wakers) b.onWake(fn);
    return b;
  }

  onWake(fn) { this.wakers.push(fn); this.brain?.onWake(fn); }
  get info() { return this.brain?.info || { level: 0, silent: true }; }
  get bands() { if (this.brain) { this.brain.bandsReadAt = performance.now(); return this.brain.bands; } return EMPTY; }
  get peaks() { return this.brain?.peaks || EMPTY; }
  state(p, now = performance.now()) { return this.brain ? this.brain.state(p, now) : null; }

  destroy() {
    this.dead = true;
    if (this.brain) { clearTimeout(this.brain.beatTimer); this.brain.predicting = false; }
    try { this.source.disconnect(this.node); } catch {}
    try { this.node?.disconnect(); this.sink?.disconnect(); } catch {}
    if (this.node?.port) this.node.port.onmessage = null;
  }
}
const EMPTY = new Float32Array(MIXER_BANDS);
