// MOTOR MUSICAL — NÚCLEO DE ANÁLISE (roda na thread de áudio: music/worklet.js)
//
// Uma análise só, compartilhada por todo o motor. Recebe o som em blocos de 128 amostras e, a cada "passo" de
// 256 amostras (~5,3 ms a 48 kHz), faz uma FFT de 1024 pontos (~21 ms de som) e divide o espectro em 40 faixas
// em escala logarítmica. Tudo o que é rápido sai daí:
//   - ataques por instrumento (fluxo espectral "SuperFlux" por grupo de faixas): bumbo, caixa/palmas, chimbal/pratos
//     e ataque geral, com limiar adaptativo e disparo NA SUBIDA (sem esperar o pico passar)
//   - curvas de ataque (ODF) para o ritmo, volume, timbre (centroide), "sujeira" do espectro (distorção),
//     energia por região (grave, médio-grave, médio, agudo, brilho) e 16 faixas para o mixer da tela
// A cada 16 passos (~85 ms), uma FFT de 8192 pontos (resolução de ~6 Hz) dá o que é harmônico:
//   - cromagrama (12 notas) com supressão de harmônicos falsos, melodia principal (altura e clareza)
//
// Sem alocação de memória depois do construtor: só buffers fixos (nada de coletor de lixo na thread de áudio).
// Este arquivo não usa nada do navegador: roda igual no AudioWorklet, na reserva da thread principal e no Node
// (bancada de testes).

export const REC = 35;   // números por registro de passo (ver layout em `record`; [34] = atraso do ataque, s)
export const HARM = 16;  // números por registro harmônico
export const EV_KICK = 1, EV_SNARE = 2, EV_HAT = 4, EV_ONSET = 8;
export const MIXER_BANDS = 16;

const NB = 40;           // faixas logarítmicas da análise rápida
const F_LO = 30, F_HI = 16000;

/** FFT complexa radix-2, in-place, com tabelas pré-calculadas. */
export class FFT {
  constructor(n) {
    this.n = n;
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); this.rev[i] = r; }
    this.cos = new Float32Array(n / 2); this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos(-2 * Math.PI * i / n); this.sin[i] = Math.sin(-2 * Math.PI * i / n); }
  }
  forward(re, im) {
    const n = this.n, rev = this.rev;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) {
        for (let k = 0, w = 0; k < half; k++, w += step) {
          const a = s + k, b = a + half, c = this.cos[w], d = this.sin[w];
          const tr = re[b] * c - im[b] * d, ti = re[b] * d + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
  }
}

const hann = n => { const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)); return w; };

/** Detector de ataque: limiar adaptativo (média + k·desvio, ~0,4 s), dispara ao cruzar subindo, com período morto. */
class Trigger {
  constructor(k, floor, refractory) { this.k = k; this.floor = floor; this.ref = refractory; this.m = 0; this.d = 0; this.armed = true; this.last = -1e9; }
  /** x: valor da curva; t: tempo (s); a: coeficiente da média. Devolve força 0..1 se cruzou o limiar, senão 0. */
  step(x, t, a) {
    const th = this.m + this.k * this.d + this.floor;
    let hit = 0;
    if (this.armed && x > th && t - this.last >= this.ref) {
      hit = Math.min(1, 0.35 + 0.65 * (x - th) / (th + 1e-6));
      this.armed = false; this.last = t;
    } else if (!this.armed && x < this.m + 0.5 * this.k * this.d + 0.5 * this.floor) this.armed = true;
    // o próprio ataque entra devagar na média (senão uma sequência de batidas fortes "se esconde" sozinha)
    const xa = Math.min(x, th * 1.5);
    this.m += (xa - this.m) * a;
    this.d += (Math.abs(xa - this.m) - this.d) * a;
    return hit;
  }
}

export class Core {
  constructor(sampleRate) {
    const sr = this.sr = sampleRate;
    this.H = sr > 64000 ? 512 : 256;           // passo (~5,3 ms)
    this.N = sr > 64000 ? 2048 : 1024;         // janela rápida (~21 ms)
    this.NK = sr > 64000 ? 16384 : 8192;       // janela harmônica (~170 ms)
    this.hopSec = this.H / sr;
    this.ring = new Float32Array(this.NK); this.wpos = 0; this.sinceHop = 0; this.hops = 0; this.filled = 0;
    this.fft = new FFT(this.N); this.fftK = new FFT(this.NK);
    this.win = hann(this.N); this.winK = hann(this.NK);
    this.re = new Float32Array(this.N); this.im = new Float32Array(this.N);
    this.reK = new Float32Array(this.NK); this.imK = new Float32Array(this.NK);
    this.pow = new Float32Array(this.N / 2 + 1);
    this.magK = new Float32Array(this.NK / 2 + 1);
    const hz = this.hz = sr / this.N; this.hzK = sr / this.NK;

    // 40 faixas triangulares em escala log (cada uma cobre pelo menos 1 posição da FFT)
    const fHi = Math.min(F_HI, sr * 0.46);
    const centers = new Float32Array(NB + 2);
    for (let i = 0; i < NB + 2; i++) centers[i] = F_LO * Math.pow(fHi / F_LO, i / (NB + 1));
    this.bCenter = centers.subarray(1, NB + 1);
    this.bLo = new Uint16Array(NB); this.bHi = new Uint16Array(NB);
    const wts = [];
    for (let b = 0; b < NB; b++) {
      const f0 = centers[b], f1 = centers[b + 1], f2 = centers[b + 2];
      let lo = Math.max(1, Math.floor(f0 / hz)), hi = Math.min(this.N / 2, Math.ceil(f2 / hz));
      if (hi <= lo) hi = lo + 1;
      this.bLo[b] = lo; this.bHi[b] = hi;
      const w = new Float32Array(hi - lo + 1); let s = 0;
      for (let k = lo; k <= hi; k++) { const f = k * hz; const v = f <= f1 ? (f - f0) / (f1 - f0) : (f2 - f) / (f2 - f1); w[k - lo] = Math.max(0, v); s += w[k - lo]; }
      if (s <= 0) { w.fill(0); w[Math.min(w.length - 1, Math.round(f1 / hz) - lo)] = 1; s = 1; }
      for (let k = 0; k < w.length; k++) w[k] /= s;
      wts.push(w);
    }
    this.bW = wts;
    this.L = new Float32Array(NB); this.R = new Float32Array(NB);
    this.Lh = [0, 1, 2, 3].map(() => new Float32Array(NB)); this.hi = 0;   // últimos 4 passos (Lh[hi] = o mais antigo)
    // grupos de instrumento (pela frequência central da faixa)
    const grp = (a, b) => { const g = []; for (let i = 0; i < NB; i++) if (this.bCenter[i] >= a && this.bCenter[i] < b) g.push(i); return Uint8Array.from(g); };
    this.gKick = grp(30, 140); this.gBody = grp(150, 500); this.gCrack = grp(1500, 5000); this.gHat = grp(7000, 20000);
    // regiões de energia (dB): grave, médio-grave, médio, agudo, brilho
    this.regions = [grp(30, 150), grp(150, 500), grp(500, 2000), grp(2000, 6000), grp(6000, 20000)];
    // mixer: 16 faixas em oitavas de 45 Hz a 12 kHz (sobre as posições da FFT)
    this.mxLo = new Uint16Array(MIXER_BANDS); this.mxHi = new Uint16Array(MIXER_BANDS);
    for (let b = 0; b < MIXER_BANDS; b++) {
      const a = 45 * Math.pow(12000 / 45, b / MIXER_BANDS), c = 45 * Math.pow(12000 / 45, (b + 1) / MIXER_BANDS);
      this.mxLo[b] = Math.max(1, Math.round(a / hz)); this.mxHi[b] = Math.max(this.mxLo[b] + 1, Math.round(c / hz));
    }
    this.flatLo = Math.round(300 / hz); this.flatHi = Math.round(2500 / hz);
    this.cenLo = Math.round(60 / hz); this.cenHi = Math.min(this.N / 2, Math.round(8000 / hz));

    this.tKick = new Trigger(1.6, 0.55, 0.11);
    this.tSnare = new Trigger(1.7, 0.35, 0.10);
    this.tHat = new Trigger(1.6, 0.30, 0.055);
    this.tOnset = new Trigger(1.5, 1.6, 0.07);
    this.avgA = 1 - Math.exp(-this.hopSec / 0.4);
    this.onw = { open: false, n: 0, t0: 0, mK: 0, mB: 0, mC: 0, mH: 0, rC: 0, k: 0, s: 0, h: 0, o: 0 };

    this.record = new Float32Array(REC);
    this.harm = new Float32Array(HARM);
    this.chroma = new Float32Array(12); this.used = new Uint8Array(12);
    this.peakF = new Float32Array(400); this.peakA = new Float32Array(400);
    this.onHop = null;   // (record, harmOrNull) => void
    this.time = 0;       // segundos de áudio já processados
    this.quietFor = 0;
  }

  /** Recebe amostras mono (qualquer tamanho). */
  push(x, t0 = null) {
    const ring = this.ring, NK = this.NK;
    for (let i = 0; i < x.length; i++) {
      ring[this.wpos] = x[i]; this.wpos = (this.wpos + 1) % NK;
      if (this.filled < NK) this.filled++;
      if (++this.sinceHop >= this.H) {
        this.sinceHop = 0;
        this.time = t0 != null ? t0 + (i + 1) / this.sr : this.time + this.hopSec;
        this.hop();
      }
    }
  }

  hop() {
    const N = this.N, ring = this.ring, NK = this.NK, re = this.re, im = this.im, win = this.win;
    let start = (this.wpos - N + NK) % NK, sum = 0;
    for (let i = 0; i < N; i++) { const v = ring[(start + i) % NK]; sum += v * v; re[i] = v * win[i]; im[i] = 0; }
    const rms = Math.sqrt(sum / N), db = 20 * Math.log10(rms + 1e-9);
    const t = this.time, gate = db > -58;
    this.quietFor = gate ? 0 : this.quietFor + this.hopSec;
    this.fft.forward(re, im);
    const pow = this.pow, norm = 1 / ((N / 4) * (N / 4));
    for (let k = 0; k <= N / 2; k++) pow[k] = (re[k] * re[k] + im[k] * im[k]) * norm;

    // faixas log + fluxo: cada faixa comparada com o MAIOR valor dela nos últimos 4 passos (~21 ms) e das vizinhas
    // 2 passos atrás (SuperFlux). Notas graves próximas "batendo" fazem o nível oscilar a cada ~20 ms — comparar só
    // com o passo anterior inventava bumbos no meio de qualquer acorde com baixo; vibrato não vira ataque.
    const L = this.L, R = this.R, Lh = this.Lh, hi = this.hi;
    let fKick = 0, fBody = 0, fCrack = 0, fHat = 0, fAll = 0;
    for (let b = 0; b < NB; b++) {
      const w = this.bW[b], lo = this.bLo[b]; let e = 0;
      for (let k = 0; k < w.length; k++) e += w[k] * pow[lo + k];
      L[b] = Math.log1p(100 * Math.sqrt(e));
    }
    const p1 = Lh[(hi + 3) % 4], p2 = Lh[(hi + 2) % 4], p3 = Lh[(hi + 1) % 4], p4 = Lh[hi];
    for (let b = 0; b < NB; b++) {
      R[b] = Math.max(p1[b], p2[b], p3[b], p4[b], b > 0 ? p2[b - 1] : 0, b < NB - 1 ? p2[b + 1] : 0);
      const d = L[b] - R[b];
      if (d > 0) fAll += d;
    }
    fKick = this.flux(this.gKick); fBody = this.flux(this.gBody); fCrack = this.flux(this.gCrack); fHat = this.flux(this.gHat);
    // assinatura de cada instrumento (subida média por faixa em cada grupo), medida na bancada:
    //   bumbo   grave sobe muito mais que o médio-grave e quase nada no agudo
    //   caixa   subida espalhada por quase todas as faixas do estalo (1,5–6,5 kHz), com corpo
    //   chimbal brilho (7 kHz+) subindo bem mais que o estalo
    // o ruído da caixa também sobe no grave, e o chimbal vaza no estalo: sem isso viravam bumbo e caixa falsos.
    // Notas sustentadas "batendo" sobem em poucas faixas (rC baixo) e não viram caixa.
    const mK = fKick / this.gKick.length, mB = fBody / this.gBody.length, mC = fCrack / this.gCrack.length, mH = fHat / (this.gHat.length || 1);
    const rC = this.rising(this.gCrack);
    Lh[hi].set(L); this.hi = (hi + 1) % 4;   // o mais antigo dá lugar ao atual

    const a = this.avgA;
    // 1) qualquer curva cruzando o limiar abre uma janela de ataque (o tempo do ataque é o do início dela)
    const kx = this.tKick.step(fKick * 1.2, t, a), sx = this.tSnare.step(fCrack + 0.5 * fBody, t, a);
    const hx = this.tHat.step(fHat, t, a), ox = this.tOnset.step(fAll, t, a);
    const w = this.onw;
    if (!w.open && gate && (kx || sx || hx || ox)) { w.open = true; w.n = 0; w.t0 = t; w.mK = w.mB = w.mC = w.mH = w.rC = 0; w.k = w.s = w.h = w.o = 0; }
    let ev = 0, kS = 0, sS = 0, hS = 0, oS = 0, lag = 0;
    if (w.open) {
      w.mK = Math.max(w.mK, mK); w.mB = Math.max(w.mB, mB); w.mC = Math.max(w.mC, mC); w.mH = Math.max(w.mH, mH); w.rC = Math.max(w.rC, rC);
      w.k = Math.max(w.k, kx); w.s = Math.max(w.s, sx); w.h = Math.max(w.h, hx); w.o = Math.max(w.o, ox);
      // 2) depois de ~10 ms (2 passos além do início), decide QUAIS instrumentos atacaram (pode ser mais de um)
      if (++w.n >= 3) {
        w.open = false; lag = t - w.t0;
        // limiares medidos na bancada (música sintética com gabarito): ver scripts/bancada-musical.mjs
        const snare = w.rC >= 0.7 && w.mC > 0.1 && w.mC > 0.5 * w.mH && w.mB > 0.3 * w.mC;
        // bumbo: grave subindo mais que o médio-grave (ou tanto quanto, com força — bumbo junto com troca de acorde);
        // com caixa junto, só um grave forte conta (o ruído da caixa também sobe no grave)
        const kick = w.mK >= 1.5 * w.mC && w.mK > 0.35 && (w.mK >= 1.25 * w.mB || (w.mK > 0.75 && w.mK >= 0.95 * w.mB)) && (!snare || w.mK > 0.8);
        const hat = !snare && w.mH > 0.05 && w.mH > 1.6 * w.mC && w.mK < 0.3;
        this.onClassify?.(w, kick, snare, hat);
        if (kick) kS = w.k || 0.5; if (snare) sS = w.s || 0.5; if (hat) hS = w.h || 0.4; oS = w.o || 0.4;
      }
    }
    if (kS) ev |= EV_KICK; if (sS) ev |= EV_SNARE; if (hS) ev |= EV_HAT; if (oS) ev |= EV_ONSET;

    // timbre: centroide (60–8000 Hz) e planicidade na faixa da guitarra/voz (distorção, grito)
    let num = 0, den = 0;
    for (let k = this.cenLo; k <= this.cenHi; k++) { num += k * pow[k]; den += pow[k]; }
    let ls = 0, ps = 0, n = 0;
    for (let k = this.flatLo; k <= this.flatHi; k++) { ls += Math.log(pow[k] + 1e-14); ps += pow[k]; n++; }
    const flat = ps > 0 ? Math.exp(ls / n) / (ps / n + 1e-14) : 0;

    const r = this.record;
    r[34] = lag;
    r[0] = t; r[1] = ev; r[2] = kS; r[3] = sS; r[4] = hS; r[5] = oS;
    r[6] = fKick * 1.2; r[7] = fCrack + 0.5 * fBody; r[8] = fHat; r[9] = fAll;
    r[10] = db; r[11] = den > 0 ? (num / den) * this.hz : 0; r[12] = flat;
    for (let g = 0; g < 5; g++) {
      const grp = this.regions[g]; let e = 0;
      for (let j = 0; j < grp.length; j++) { const w = this.bW[grp[j]], lo = this.bLo[grp[j]]; for (let k = 0; k < w.length; k++) e += w[k] * pow[lo + k]; }
      r[13 + g] = 10 * Math.log10(e + 1e-12);
    }
    for (let b = 0; b < MIXER_BANDS; b++) {
      let p = 0; const lo = this.mxLo[b], hi = this.mxHi[b];
      for (let k = lo; k < hi; k++) p += pow[k];
      r[18 + b] = 10 * Math.log10(p / (hi - lo) + 1e-12);
    }

    let harm = null;
    if (++this.hops % 16 === 0 && this.filled >= NK && gate) harm = this.harmonic(t);
    this.onHop?.(r, harm);
  }

  /** Fluxo positivo (2 passos atrás) num grupo de faixas. */
  flux(g) {
    const L = this.L, R = this.R; let s = 0;
    for (let j = 0; j < g.length; j++) { const b = g[j], d = L[b] - R[b]; if (d > 0) s += d; }
    return s;
  }

  /** Fração das faixas de um grupo que subiram neste passo. */
  rising(g) {
    const L = this.L, R = this.R; let n = 0;
    for (let j = 0; j < g.length; j++) if (L[g[j]] - R[g[j]] > 0.08) n++;
    return g.length ? n / g.length : 0;
  }

  /** Cromagrama + melodia, numa FFT longa. */
  harmonic(t) {
    const NK = this.NK, ring = this.ring, re = this.reK, im = this.imK, w = this.winK, hz = this.hzK;
    const start = this.wpos;
    for (let i = 0; i < NK; i++) { re[i] = ring[(start + i) % NK] * w[i]; im[i] = 0; }
    this.fftK.forward(re, im);
    const mag = this.magK;
    for (let k = 0; k <= NK / 2; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    // picos (notas) entre 65 Hz e 4,2 kHz, acima do "chão" local do espectro
    const i0 = Math.ceil(65 / hz), i1 = Math.min(NK / 2 - 2, Math.floor(4200 / hz));
    let np = 0, maxA = 0;
    for (let i = i0; i <= i1 && np < 400; i++) {
      const m = mag[i];
      if (m <= mag[i - 1] || m < mag[i + 1]) continue;
      let floor = 0; for (let j = -12; j <= 12; j += 3) floor += mag[Math.max(1, i + j)]; floor /= 9;
      if (m < floor * 2.2) continue;
      // posição exata do pico (interpolação parabólica no log)
      const a1 = Math.log(mag[i - 1] + 1e-12), a2 = Math.log(m + 1e-12), a3 = Math.log(mag[i + 1] + 1e-12);
      const dlt = 0.5 * (a1 - a3) / (a1 - 2 * a2 + a3 || 1e-9);
      this.peakF[np] = (i + dlt) * hz; this.peakA[np] = m; np++;
      if (m > maxA) maxA = m;
    }
    const c = this.chroma; c.fill(0);
    let tot = 0;
    for (let p = 0; p < np; p++) {
      const f = this.peakF[p], amp = this.peakA[p];
      if (amp < maxA * 0.02) continue;
      // 5º e 7º harmônicos de uma nota mais grave e forte caem em terça maior e sétima falsas: contam pouco
      let wgt = 1;
      for (let q = 0; q < p && wgt > 0.2; q++) {
        if (this.peakA[q] < 0.25 * amp) continue;
        const ratio = f / this.peakF[q], k = Math.round(ratio);
        if ((k === 5 || k === 7) && Math.abs(ratio - k) < 0.025 * k) wgt = 0.15;
      }
      const pc = ((Math.round(12 * Math.log2(f / 261.63)) % 12) + 12) % 12;
      const v = Math.sqrt(amp) * wgt;
      c[pc] += v; tot += v;
    }
    const h = this.harm;
    h[0] = t;
    let top = 0;
    if (tot > 0) {
      for (let i = 0; i < 12; i++) { c[i] /= tot; h[1 + i] = c[i]; }
      // concentração nas 4 notas mais fortes: harmonia clara x ruído espalhado
      let s4 = 0; const used = this.used; used.fill(0);
      for (let r = 0; r < 4; r++) { let bi = 0, bv = -1; for (let i = 0; i < 12; i++) if (!used[i] && c[i] > bv) { bv = c[i]; bi = i; } used[bi] = 1; s4 += bv; }
      top = s4;
    } else for (let i = 0; i < 12; i++) h[1 + i] = 0;
    // melodia: altura com maior "saliência" (soma dos harmônicos) entre Dó3 e Dó6, em terços de semitom
    let best = 0, bestM = 0, total = 0;
    for (let m3 = 48 * 3; m3 <= 84 * 3; m3++) {
      const f0 = 440 * Math.pow(2, (m3 / 3 - 69) / 12);
      let s = 0;
      for (let k = 1; k <= 5; k++) {
        const bin = Math.round(k * f0 / hz);
        if (bin >= NK / 2 - 1) break;
        const v = Math.max(mag[bin - 1], mag[bin], mag[bin + 1]);
        s += v * Math.pow(0.8, k - 1);
      }
      total += s;
      if (s > best) { best = s; bestM = m3 / 3; }
    }
    const mean = total / (84 * 3 - 48 * 3 + 1);
    h[13] = bestM; h[14] = mean > 0 ? Math.max(0, Math.min(1, (best / mean - 2.5) / 5)) : 0; h[15] = top;
    return h;
  }
}
