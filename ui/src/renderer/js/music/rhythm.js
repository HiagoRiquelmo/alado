// MOTOR MUSICAL — RITMO: andamento, fase da batida, compasso e PREVISÃO da próxima batida
//
// O motor anterior reagia à batida depois que ela acontecia (e ainda esperava o próximo quadro). Aqui o ritmo é
// acompanhado como um relógio: sabendo o período e a fase, dá para dizer QUANDO vai cair a próxima batida e acender
// os LEDs nesse instante, descontando o atraso da captura e do dispositivo.
//
//   andamento   autocorrelação da curva de ataques (~6 s) com preferência suave por 120 BPM e reforço do dobro do
//               período (resolve a confusão "metade/dobro"); troca só com duas leituras seguidas concordando
//   fase        pente de impulsos no período sobre os últimos ~4 s + correção fina a cada bumbo (malha de fase)
//   confiança   quanto das batidas previstas de fato tiveram um ataque perto (±60 ms) e o quão nítido é o período
//   compasso    a batida de cada 4 com mais bumbo, menos caixa e mais troca de acorde é o tempo forte
import { clamp } from './palette.js';

const WIN_S = 6;

export class Rhythm {
  constructor(hopSec) {
    this.hop = hopSec;
    this.len = Math.round(WIN_S / hopSec);
    this.odf = new Float32Array(this.len); this.pos = 0; this.count = 0;
    this.lastT = 0;              // tempo (ms) do último passo recebido
    this.period = 0;             // ms; 0 = sem andamento
    this.ref = 0; this.refIdx = 0; // tempo (ms) de uma batida conhecida e o número dela
    this.conf = 0; this.peaky = 0; this.hit = 0;
    this.cand = 0; this.candN = 0;
    this.bar = new Float32Array(4); this.down = 0;
    this.checked = -1;           // última batida prevista já conferida
    this.onsetTimes = new Float64Array(32); this.onsetPos = 0;
    this.ac = new Float32Array(Math.ceil(2.1 / hopSec));
  }

  reset() { this.odf.fill(0); this.count = 0; this.period = 0; this.ref = 0; this.refIdx = 0; this.conf = 0; this.hit = 0; this.bar.fill(0); this.candN = 0; this.checked = -1; }

  /** Um passo da análise: valor da curva de ataques e o tempo dele (ms). */
  push(v, t) { this.odf[this.pos] = v; this.pos = (this.pos + 1) % this.len; this.count++; this.lastT = t; this.verify(t); }

  /** Ataque detectado (bumbo = kick true): corrige a fase e alimenta o compasso. */
  onset(t, strength, kick, snare) {
    this.onsetTimes[this.onsetPos] = t; this.onsetPos = (this.onsetPos + 1) % this.onsetTimes.length;
    if (!this.period) return;
    const idx = this.indexAt(t), bt = this.timeOf(idx), err = t - bt;
    if (Math.abs(err) < 0.12 * this.period && kick) {
      // malha de fase: puxa a batida prevista um quarto do erro na direção do bumbo e ajusta de leve o período
      this.ref = bt + 0.25 * err; this.refIdx = idx;
      this.period = clamp(this.period + 0.02 * err, 280, 1100);
    }
    if (Math.abs(err) < 0.15 * this.period) {
      const b = ((idx % 4) + 4) % 4;
      if (kick) this.bar[b] += strength;
      if (snare) this.bar[b] -= 0.6 * strength;
    }
  }

  /** Troca de harmonia em t (quanto o acorde mudou, 0..~1): acordes costumam trocar no tempo forte. */
  harmony(t, amount) {
    if (!this.period || amount < 0.15) return;
    const idx = this.indexAt(t), err = t - this.timeOf(idx);
    if (Math.abs(err) < 0.3 * this.period) this.bar[((idx % 4) + 4) % 4] += 1.5 * amount;
  }

  indexAt(t) { return Math.round(this.refIdx + (t - this.ref) / this.period); }
  timeOf(i) { return this.ref + (i - this.refIdx) * this.period; }

  /** Confere as batidas previstas que já passaram: teve ataque perto? (vira a confiança) */
  verify(t) {
    if (!this.period) return;
    const i = Math.floor(this.refIdx + (t - 80 - this.ref) / this.period); // última batida que já passou há ≥80 ms
    if (i <= this.checked) return;
    this.checked = i;
    const bt = this.timeOf(i);
    let near = false;
    for (let k = 0; k < this.onsetTimes.length; k++) if (Math.abs(this.onsetTimes[k] - bt) < 60) { near = true; break; }
    this.hit += ((near ? 1 : 0) - this.hit) * 0.15;
    for (let b = 0; b < 4; b++) this.bar[b] *= 0.985;
    let best = 0; for (let b = 1; b < 4; b++) if (this.bar[b] > this.bar[best]) best = b;
    this.down = best;
    this.conf = clamp((this.hit - 0.35) / 0.45) * clamp((this.peaky - 0.15) / 0.35);
  }

  /** Reestima andamento e fase (chamar ~2×/s). */
  update() {
    if (this.count < this.len * 0.6) return;
    const n = this.len, o = this.odf, p0 = this.pos, hop = this.hop * 1000;
    // média tirada (só o que sobe acima do normal conta)
    let mean = 0; for (let i = 0; i < n; i++) mean += o[i]; mean /= n;
    const at = i => o[(p0 + i) % n] - mean;  // i = 0 é o mais antigo
    const minLag = Math.round(60 / 200 / this.hop), maxLag = Math.round(60 / 60 / this.hop);
    const ac = this.ac, top = Math.min(ac.length - 1, maxLag * 2 + 1);
    for (let lag = minLag; lag <= top; lag++) {
      let s = 0; for (let i = lag; i < n; i++) s += at(i) * at(i - lag);
      ac[lag] = s / (n - lag);
    }
    let best = 0, bv = -Infinity, sum = 0, sq = 0, cnt = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = 60 / (lag * this.hop);
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.8, 2));
      const v = (ac[lag] + 0.5 * (ac[Math.min(top, lag * 2)] || 0)) * (0.4 + 0.6 * prior);
      sum += v; sq += v * v; cnt++;
      if (v > bv) { bv = v; best = lag; }
    }
    if (!best || bv <= 0) { this.peaky *= 0.8; return; }
    const m = sum / cnt, sd = Math.sqrt(Math.max(1e-12, sq / cnt - m * m));
    this.peaky += (clamp((bv - m) / (sd * 4)) - this.peaky) * 0.3;
    // período com precisão abaixo de um passo (parábola nos vizinhos)
    const y1 = ac[best - 1] || 0, y2 = ac[best], y3 = ac[best + 1] || 0, dn = y1 - 2 * y2 + y3;
    const lag = best + (dn ? 0.5 * (y1 - y3) / dn : 0);
    const P = lag * hop;
    if (!this.period) { this.period = P; }
    else {
      const r = P / this.period;
      if (Math.abs(r - 1) < 0.05) { this.period += (P - this.period) * 0.3; this.candN = 0; }
      else if (Math.abs(this.cand - P) / P < 0.05) { if (++this.candN >= 2) { this.period = P; this.candN = 0; this.conf *= 0.5; } }
      else { this.cand = P; this.candN = 1; }
    }
    // fase: pente de impulsos no período sobre os últimos ~4 s; escolhe o deslocamento com mais ataque
    const per = this.period / hop, span = Math.min(n - 1, Math.round(4000 / hop));
    let bestPh = 0, bestS = -Infinity;
    for (let ph = 0; ph < per; ph += 1) {
      let s = 0;
      for (let k = 0; ; k++) {
        const back = Math.round(ph + k * per);
        if (back > span) break;
        const i = n - 1 - back, w = 1 - 0.5 * back / span;
        s += w * Math.max(at(i), at(Math.max(0, i - 1)) * 0.6, at(Math.min(n - 1, i + 1)) * 0.6);
      }
      if (s > bestS) { bestS = s; bestPh = ph; }
    }
    const beatT = this.lastT - bestPh * hop;
    if (!this.ref) { this.ref = beatT; this.refIdx = 0; return; }
    // junta com a fase atual sem perder a numeração das batidas (o compasso depende dela)
    const idx = this.indexAt(beatT), pred = this.timeOf(idx);
    let d = beatT - pred;
    if (Math.abs(d) > this.period / 2) d -= Math.sign(d) * this.period;
    this.ref = pred + d * (this.conf > 0.5 ? 0.2 : 0.6); this.refIdx = idx;
  }

  get bpm() { return this.period ? 60000 / this.period : 0; }

  /** Próxima batida a partir de t (ms): { t, idx, down } ou null sem andamento. */
  next(t) {
    if (!this.period) return null;
    let i = this.indexAt(t); if (this.timeOf(i) < t) i++;
    return { t: this.timeOf(i), idx: i, down: (((i - this.down) % 4) + 4) % 4 === 0 };
  }
  /** Próximo tempo forte depois de t. */
  nextDown(t) {
    const nb = this.next(t); if (!nb) return null;
    let i = nb.idx; while ((((i - this.down) % 4) + 4) % 4 !== 0) i++;
    return this.timeOf(i);
  }
}
