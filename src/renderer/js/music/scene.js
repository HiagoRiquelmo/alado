// MOTOR MUSICAL — CENA: estrutura da música (trechos, subida, drop) e emoção
//
// Trabalha em "fatias" de 0,25 s: os registros de 5 ms da análise são resumidos numa fatia (volume, energia por
// região, timbre, distorção, quantos bumbos/caixas/chimbais, harmonia). Sobre as fatias:
//
// ESTRUTURA
//   trecho novo  o som do último 1,5 s comparado com os 6 s anteriores (distância entre os "retratos", normalizada
//                pelo que é normal NESTA música). Pico acima do normal = mudança de trecho (verso → refrão...).
//                O motor de expressão troca a paleta no próximo tempo forte, não no meio do compasso.
//   subida       volume, agudo e densidade de ataques subindo juntos por alguns segundos (caixa acelerando,
//                "riser"), com o grave saindo
//   drop         logo depois de uma subida: o grave e o bumbo voltam de uma vez
//   nível        o quanto o trecho atual é mais forte ou mais fraco que a média da música
//
// EMOÇÃO (as duas réguas da tela: Triste ↔ Alegre e Calmo ↔ Raiva)
//   valência     acordes menores x maiores (proporção ao longo do tempo), tom maior/menor, consonância, brilho
//   energia      volume, densidade de ataques, bumbo, movimento, brilho, andamento (com confiança do ritmo)
//   tensão       distorção (espectro sujo na faixa da guitarra/voz), agudo áspero, dissonância, power chords
//   agitação     metade energia, metade tensão (régua Calmo ↔ Raiva)
// A emoção é medida sobre o trecho: ao mudar de trecho ela se acomoda em ~1 s (no motor anterior, sempre ~4 s).
import { clamp } from './palette.js';
import { EV_KICK, EV_SNARE, EV_HAT, EV_ONSET } from './core.js';

const SLICE = 0.25;
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const ROUGH = [0, 1, 0.55, 0.2, 0.12, 0.05, 0.75, 0.05, 0.12, 0.2, 0.55, 1];
const D = 24;          // dimensões do "retrato" de cada fatia
const HIST = 40;       // fatias guardadas (10 s)
const ema = (prev, next, dt, tau) => prev + (next - prev) * (1 - Math.exp(-dt / tau));

function corr(c, profile, tonic) {
  let mx = 0, my = 0;
  for (let i = 0; i < 12; i++) { mx += c[i]; my += profile[i]; }
  mx /= 12; my /= 12;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < 12; i++) { const x = c[(i + tonic) % 12] - mx, y = profile[i] - my; sxy += x * y; sxx += x * x; syy += y * y; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

export class Scene {
  constructor() {
    this.hist = Array.from({ length: HIST }, () => new Float32Array(D)); this.hpos = 0; this.hcount = 0;
    this.mean = new Float32Array(D); this.dev = new Float32Array(D).fill(1);
    this.a = new Float32Array(D); this.b = new Float32Array(D); this.z = new Float32Array(13);
    this.chordC = new Float32Array(12); this.keyC = new Float32Array(12);
    this.loudHist = new Float32Array(16); this.highHist = new Float32Array(16); this.rateHist = new Float32Array(16); this.lowHist = new Float32Array(16);
    this.resetSong();
    this.acc = { n: 0, pw: 0, reg: new Float64Array(5), cen: 0, cenW: 0, flat: 0, flatN: 0, flux: 0, k: 0, s: 0, h: 0, o: 0, t: 0 };
    this.events = [];   // { type: 'section'|'drop'|'song', t } para o motor de expressão
  }

  resetSong() {
    this.musicTime = 0; this.loudLong = -25; this.quietFor = 0;
    this.valence = 0.5; this.energy = 0.35; this.tension = 0.25; this.conf = 0;
    this.minorRatio = 0.3; this.powerRatio = 0; this.clarity = 0.5; this.modeScore = 0; this.diss = 0.05;
    this.key = null; this.keyCand = null; this.keyFor = 0; this.keyScore = 0;
    this.novM = 0.5; this.novD = 0.3; this.cdM = undefined; this.cdD = undefined; this.novelty = 0; this.sinceBoundary = 0; this.section = 0;
    this.sectionLoud = -25; this.sectionN = 0; this.level = 0.5;
    this.buildup = 0; this.buildMax = 0; this.buildTime = 0; this.fastUntil = 0;
    this.hcount = 0; this.chordC.fill(0); this.keyC.fill(0); this.tRef = undefined;
    this.feat = { loud: -60, flat: 0.1, cen: 1500, onsetRate: 0, kickRate: 0, snareRate: 0, hatRate: 0, flux: 0, reg: [-60, -60, -60, -60, -60] };
  }

  /** Um registro de passo da análise (core.js). */
  addRecord(r) {
    const a = this.acc, pw = Math.pow(10, r[10] / 10);
    a.n++; a.pw += pw; a.t = r[0];
    for (let g = 0; g < 5; g++) a.reg[g] += Math.pow(10, r[13 + g] / 10);
    a.cen += r[11] * pw; a.cenW += pw; a.flux += r[9];
    const ev = r[1];
    if (!ev) { a.flat += r[12]; a.flatN++; }   // ataques não entram na medida de distorção (caixa é ruído passageiro)
    if (ev & EV_KICK) a.k++; if (ev & EV_SNARE) a.s++; if (ev & EV_HAT) a.h++; if (ev & EV_ONSET) a.o++;
  }

  /** Registro harmônico (cromagrama, melodia). */
  addHarm(h) {
    if (h[15] <= 0) return;
    for (let i = 0; i < 12; i++) { this.chordC[i] = this.chordC[i] * 0.55 + h[1 + i] * 0.45; this.keyC[i] = this.keyC[i] * 0.99 + h[1 + i] * 0.01; }
    this.updateHarmony();
  }

  /** Fecha uma fatia se já juntou 0,25 s de passos. hopSec: duração de um passo. rhythm: Rhythm. */
  tick(hopSec, rhythm, now) {
    const a = this.acc;
    if (a.n * hopSec < SLICE) return false;
    const dt = a.n * hopSec;
    const loud = 10 * Math.log10(a.pw / a.n + 1e-12);
    const f = this.feat;
    f.loud = loud; for (let g = 0; g < 5; g++) f.reg[g] = 10 * Math.log10(a.reg[g] / a.n + 1e-12);
    f.cen = a.cenW > 0 ? a.cen / a.cenW : f.cen;
    if (a.flatN) f.flat = ema(f.flat, a.flat / a.flatN, dt, 1.2);
    f.onsetRate = ema(f.onsetRate, a.o / dt, dt, 2); f.kickRate = ema(f.kickRate, a.k / dt, dt, 2);
    f.snareRate = ema(f.snareRate, a.s / dt, dt, 2); f.hatRate = ema(f.hatRate, a.h / dt, dt, 2);
    f.flux = ema(f.flux, a.flux / a.n, dt, 1);
    this.raw = this.raw || new Float32Array(4);
    this.raw[0] = a.o / dt; this.raw[1] = a.k / dt; this.raw[2] = a.s / dt; this.raw[3] = a.h / dt;
    a.n = 0; a.pw = 0; a.reg.fill(0); a.cen = 0; a.cenW = 0; a.flat = 0; a.flatN = 0; a.flux = 0; a.k = a.s = a.h = a.o = 0;

    const silent = loud < -58;
    this.quietFor = silent ? this.quietFor + dt : 0;
    if (this.quietFor > 1.2 && this.musicTime > 0) { this.resetSong(); this.events.push({ type: 'song', t: now }); return true; }
    if (silent) return true;
    this.musicTime += dt;
    this.loudLong = ema(this.loudLong, loud, dt, this.musicTime < 6 ? 1.2 : 20);
    this.structure(dt, rhythm, now);
    this.mood(dt, rhythm);
    return true;
  }

  // ---------------------------------------------------------------- estrutura
  structure(dt, rhythm, now) {
    const f = this.feat, v = this.hist[this.hpos];
    v[0] = f.loud; for (let g = 0; g < 5; g++) v[1 + g] = f.reg[g] - f.loud; // timbre: energia de cada região relativa ao volume
    // taxas de ataque da própria fatia (as suavizadas atrasavam a novidade em segundos)
    v[6] = f.cen / 400; v[7] = f.flat * 12; v[8] = this.raw[0]; v[9] = this.raw[1] * 1.5; v[10] = this.raw[2] * 1.5; v[11] = this.raw[3];
    for (let i = 0; i < 12; i++) v[12 + i] = this.chordC[i] * 2; // acordes mudam a todo compasso: pesam pouco na novidade
    this.hpos = (this.hpos + 1) % HIST; this.hcount++;
    // normal desta música (média e desvio por dimensão, ~30 s)
    const k = 1 - Math.exp(-dt / (this.musicTime < 10 ? 4 : 30));
    for (let d = 0; d < D; d++) { this.mean[d] += (v[d] - this.mean[d]) * k; this.dev[d] += (Math.abs(v[d] - this.mean[d]) - this.dev[d]) * k; }
    this.sinceBoundary += dt;

    // novidade: últimos 2 s (8 fatias) contra os 6 s anteriores (24 fatias). Cada dimensão vira "quantos desvios
    // normais desta música ela mudou"; as 12 notas viram uma dimensão só (distância entre os acordes médios — eles
    // mudam a todo compasso e, separados, afogavam o resto). A novidade é a média das 4 dimensões que mais mudaram:
    // um refrão costuma mudar poucas coisas com força (brilho, densidade, volume), não todas um pouco.
    if (this.hcount >= 32) {
      const A = this.a, B = this.b; A.fill(0); B.fill(0);
      for (let j = 0; j < 32; j++) {
        const h = this.hist[(this.hpos - 1 - j + HIST * 2) % HIST], dst = j < 8 ? A : B;
        for (let d = 0; d < D; d++) dst[d] += h[d];
      }
      const z = this.z;
      for (let d = 0; d < 12; d++) z[d] = Math.abs((A[d] / 8 - B[d] / 24) / (this.dev[d] + 0.15));
      let ab = 0, aa = 0, bb = 0;
      for (let d = 12; d < D; d++) { ab += A[d] * B[d]; aa += A[d] * A[d]; bb += B[d] * B[d]; }
      const cd = aa && bb ? 1 - ab / Math.sqrt(aa * bb) : 0;
      this.cdM = ema(this.cdM ?? cd, cd, dt, 20); this.cdD = ema(this.cdD ?? 0.05, Math.abs(cd - this.cdM), dt, 20);
      z[12] = 0.6 * Math.abs(cd - this.cdM) / (this.cdD + 0.02); // harmonia pesa menos: acordes mudam o tempo todo
      // média das 4 maiores
      let t1 = 0, t2 = 0, t3 = 0, t4 = 0;
      for (let d = 0; d < 13; d++) { const v = z[d]; if (v > t1) { t4 = t3; t3 = t2; t2 = t1; t1 = v; } else if (v > t2) { t4 = t3; t3 = t2; t2 = v; } else if (v > t3) { t4 = t3; t3 = v; } else if (v > t4) t4 = v; }
      const nov = (t1 + t2 + t3 + t4) / 4;
      this.onNovelty?.(A, B, this.dev, nov);
      this.novelty = nov;
      const isPeak = nov > this.novM + 2.2 * this.novD && nov > 0.9;
      this.novM = ema(this.novM, Math.min(nov, this.novM + 3 * this.novD), dt, 15);
      this.novD = ema(this.novD, Math.abs(nov - this.novM), dt, 15);
      if (isPeak && this.sinceBoundary > 5 && this.musicTime > 8) this.boundary(now, rhythm, 'section');
    }

    // subida: inclinação (regressão nos últimos 4 s) de volume, agudo e densidade de ataques; grave saindo ajuda
    const i = this.hcount % 16;
    this.loudHist[i] = f.loud; this.highHist[i] = (f.reg[3] + f.reg[4]) / 2; this.rateHist[i] = f.onsetRate + f.snareRate; this.lowHist[i] = f.reg[0];
    if (this.hcount >= 16) {
      const slope = arr => { let sx = 0, sy = 0, sxy = 0, sxx = 0; for (let j = 0; j < 16; j++) { const x = j * SLICE, y = arr[(i + 1 + j) % 16]; sx += x; sy += y; sxy += x * y; sxx += x * x; } return (16 * sxy - sx * sy) / (16 * sxx - sx * sx); };
      const sL = slope(this.loudHist), sH = slope(this.highHist), sR = slope(this.rateHist), sB = slope(this.lowHist);
      const rising = clamp(sL / 1.2) * 0.3 + clamp(sH / 1.8) * 0.3 + clamp(sR / 1.2) * 0.3 + clamp(-sB / 2) * 0.1;
      const together = (sL > 0.2 ? 1 : 0) + (sH > 0.3 ? 1 : 0) + (sR > 0.2 ? 1 : 0) >= 2 ? 1 : 0.3;
      this.buildup = ema(this.buildup, clamp(rising * together * 1.4), dt, rising > this.buildup ? 0.8 : 0.5);
      this.buildMax = Math.max(this.buildup, this.buildMax - dt / 3);
      // quanto tempo seguido a subida durou (uma subida de verdade leva segundos; um tropeço não vira drop)
      this.buildTime = this.buildup > 0.35 ? (this.buildTime || 0) + dt : Math.max(0, (this.buildTime || 0) - dt * 0.5);
    }
    this.sectionLoud = ema(this.sectionLoud, f.loud, dt, this.sectionN < 8 ? 0.6 : 6); this.sectionN++;
    this.level = clamp(0.5 + (this.sectionLoud - this.loudLong) / 8);
  }

  /**
   * Drop, conferido a cada bumbo (sem esperar a fatia fechar): logo depois de uma subida, o grave volta de uma vez —
   * mais de 6 dB acima do nível de grave do último ~1 s. O ruído da subida também cresce no grave, mas aos poucos.
   */
  kickCheck(now, lowDb, lowRef) {
    if (this.buildMax > 0.5 && this.buildTime >= 2 && lowDb - lowRef > 8 && this.sinceBoundary > 2) {
      this.buildTime = 0;
      this.buildMax = 0; this.buildup = 0;
      this.boundary(now, null, 'drop');
    }
  }

  boundary(now, rhythm, type) {
    this.sinceBoundary = 0; this.section++; this.sectionN = 0; this.fastUntil = this.musicTime + 3;
    // a troca de cor cai no próximo tempo forte (se o ritmo estiver firme e ele vier logo)
    let at = now;
    if (rhythm && rhythm.conf > 0.45) { const d = rhythm.nextDown(now); if (d && d - now < 2500) at = d; }
    this.events.push({ type, t: at });
  }

  // ---------------------------------------------------------------- harmonia
  updateHarmony() {
    const c = this.chordC;
    let sum = 0; for (let i = 0; i < 12; i++) sum += c[i];
    if (sum <= 0) return;
    let best = 0, minor = false, bestMaj = 0, bestMin = 0, root = 0;
    for (let r = 0; r < 12; r++) {
      const maj = c[r] + c[(r + 4) % 12] + c[(r + 7) % 12], min = c[r] + c[(r + 3) % 12] + c[(r + 7) % 12];
      if (maj > best) { best = maj; minor = false; root = r; }
      if (min > best) { best = min; minor = true; root = r; }
      if (maj > bestMaj) bestMaj = maj; if (min > bestMin) bestMin = min;
    }
    const clear = best / sum >= 0.5;
    this.clarity += ((clear ? 1 : 0) - this.clarity) * 0.03;
    // dissonância entre as 4 notas mais fortes (só na medida em que o som é tonal)
    let i1 = 0; for (let i = 1; i < 12; i++) if (c[i] > c[i1]) i1 = i;
    const top = [i1, -1, -1, -1];
    for (let r = 1; r < 4; r++) { let bi = -1; for (let i = 0; i < 12; i++) if (top.indexOf(i) < 0 && (bi < 0 || c[i] > c[bi])) bi = i; top[r] = bi; }
    let ts = 0, d = 0;
    for (let x = 0; x < 4; x++) ts += c[top[x]];
    for (let x = 0; x < 4; x++) for (let y = x + 1; y < 4; y++) d += c[top[x]] * c[top[y]] * ROUGH[Math.abs(top[x] - top[y])];
    const tonal = clamp((ts / sum - 0.5) / 0.3);
    this.diss += ((ts > 0 ? d / (ts * ts) : 0) * tonal - this.diss) * 0.08;
    if (clear) {
      const fifth = c[root] + c[(root + 7) % 12], third = Math.max(c[(root + 3) % 12], c[(root + 4) % 12]);
      const power = third < 0.28 * fifth;
      this.powerRatio += ((power ? 1 : 0) - this.powerRatio) * 0.02;
      const ambiguous = Math.abs(bestMaj - bestMin) < 0.08 * best;
      if (!power && !ambiguous) this.minorRatio += ((minor ? 1 : 0) - this.minorRatio) * (this.musicTime < this.fastUntil ? 0.08 : 0.03);
    }
    let maj = -1, min = -1;
    for (let t = 0; t < 12; t++) { maj = Math.max(maj, corr(this.keyC, MAJOR, t)); min = Math.max(min, corr(this.keyC, MINOR, t)); }
    this.modeScore = clamp((maj - min) * 5, -1, 1);
  }

  // ---------------------------------------------------------------- emoção
  mood(dt, rhythm) {
    const f = this.feat, fast = this.musicTime < this.fastUntil;
    const loudAbs = clamp((f.loud + 42) / 32), loudRel = clamp(0.5 + (f.loud - this.loudLong) / 10);
    const density = clamp(f.onsetRate / 6), kick = clamp(f.kickRate / 2.2), flux = clamp(f.flux / 5);
    const bright = clamp((f.cen - 900) / 2600);
    const tempo = rhythm.conf > 0.3 ? clamp((rhythm.bpm - 70) / 100) : 0.35;
    const e = 0.18 * loudAbs + 0.14 * loudRel + 0.22 * density + 0.16 * kick + 0.10 * flux + 0.08 * bright + 0.12 * tempo * (0.5 + 0.5 * rhythm.conf);
    const te = clamp(0.5 + (e - 0.42) * 1.8);

    const noisy = clamp((f.flat - 0.15) / 0.35);
    const highShare = clamp((f.reg[3] - f.loud + 14) / 10);
    const harsh = highShare * clamp((f.flat - 0.15) / 0.25);
    const rough = clamp((this.diss - 0.06) / 0.12);
    const power = this.powerRatio * clamp(noisy * 1.5);
    const dist = Math.max(noisy, harsh, 0.8 * power);
    const drive = clamp((this.energy - 0.3) / 0.4);
    const raw = 0.8 * dist * (0.7 + 0.3 * drive) + 0.4 * rough + 0.12 * density * dist;
    const serene = (1 - rough) * (1 - noisy) * (1 - 0.8 * harsh) * (0.6 + 0.4 * this.clarity);
    const moodK = 1 - 0.3 * clamp((this.valence - 0.5) / 0.3) + 0.1 * clamp((0.5 - this.valence) / 0.3);
    const absT = clamp(0.05 + raw * moodK - 0.08 * serene);
    if (this.tRef === undefined || this.musicTime < 3) this.tRef = absT;
    this.tRef = ema(this.tRef, absT, dt, 25);
    const tt = clamp(absT + 0.5 * (absT - this.tRef));

    this.updateKey(dt);
    const key = this.key === 'major' ? 0.07 : this.key === 'minor' ? -0.07 : 0;
    const consonance = (1 - rough) * this.clarity - 0.5;
    const tv = clamp(0.5 + 0.09 * this.modeScore * (1 - power) - 0.85 * (this.minorRatio - 0.3) * (1 - 0.5 * power)
      + 0.10 * (bright - 0.45) + 0.04 * (tempo - 0.5) + 0.05 * consonance - 0.22 * power + key);

    // emoção do trecho: ao mudar de trecho acomoda em ~1 s; dentro do trecho anda devagar (uma nota não muda o clima)
    const k = fast ? 0.35 : 1;
    this.valence = ema(this.valence, tv, dt, 3.5 * k);
    this.energy = ema(this.energy, te, dt, (te > this.energy ? 1.2 : 2.2) * k);
    this.tension = ema(this.tension, tt, dt, (tt > this.tension ? 2 : 3.2) * k);
    this.conf = clamp(this.musicTime / 8) * (0.5 + 0.5 * clamp(this.clarity + this.powerRatio));
  }

  updateKey(dt) {
    this.keyScore = ema(this.keyScore, 0.5 * this.modeScore + 2.2 * (0.33 - this.minorRatio), dt, 3);
    const readable = this.musicTime > 6 && this.clarity > 0.3 && this.powerRatio < 0.5;
    const c = !readable ? null : this.keyScore > 0.12 ? 'major' : this.keyScore < -0.12 ? 'minor' : this.key;
    if (c === this.key) { this.keyCand = c; this.keyFor = 0; return; }
    if (c !== this.keyCand) { this.keyCand = c; this.keyFor = 0; }
    this.keyFor += dt;
    if (this.keyFor >= 3) { this.key = c; this.keyFor = 0; }
  }

  /** Eixos com a calibração da pessoa (−50..50 → ±0,25). */
  axes(bias = {}) {
    return {
      valence: clamp(this.valence + (bias.valence || 0) / 200),
      energy: this.energy, tension: this.tension,
      agitation: clamp(0.5 * this.energy + 0.5 * this.tension + (bias.agitation || 0) / 200)
    };
  }
}
