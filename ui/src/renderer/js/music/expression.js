// MOTOR MUSICAL — EXPRESSÃO: da cena musical para a cor de cada LED
//
// O motor anterior pintava a fita inteira com uma paleta + um brilho que pulsava. Aqui a luz é a soma de camadas,
// cada uma contando uma parte da música:
//   clima      paleta das duas réguas (regras de cor do dono do projeto) deslizando pela fita; velocidade pela
//              energia, pela subida e pelo drop. Troca de paleta NO TEMPO FORTE quando o trecho muda.
//   dinâmica   brilho de base pelo nível do trecho e pelo volume do momento (sobe e desce com a música)
//   bumbo      pulso de brilho na fita inteira (na batida prevista, quando o ritmo está firme)
//   caixa      clarão claro que nasce num ponto e se espalha como uma onda
//   chimbal    brilhos curtos em pontos soltos da fita
//   melodia    um ponto de luz que anda pela fita com a altura da nota principal
//   subida     mais brilhos, mais velocidade, brilho subindo
//   drop       explosão clara que abre a paleta nova
// Antiestroboscópio: bumbo não reacende antes de 220 ms, caixa antes de 150 ms, explosão só 1 a cada 6 s.
import { clamp, paletteFor, dipBetween } from './palette.js';

const MAX_BURSTS = 4, MAX_SPARKS = 40;
const ema = (prev, next, dt, tau) => prev + (next - prev) * (1 - Math.exp(-dt / tau));
const lerp3 = (out, a, b, t) => { for (let c = 0; c < 3; c++) out[c] = a[c] + (b[c] - a[c]) * t; return out; };
const towardWhite = (out, a, t) => { for (let c = 0; c < 3; c++) out[c] = a[c] + (255 - a[c]) * t; return out; };
const newPal = () => [[30, 60, 160], [40, 80, 150], [0, 150, 180]];

export class Expression {
  constructor() {
    this.pal = newPal(); this.tgt = newPal(); this.from = newPal(); this.to = newPal();
    this.fadeT = 0; this.fadeDur = 0; this.pending = null; this.followTau = 6;
    this.dip = new Float32Array(3);
    this.phase = 0; this.last = 0;
    this.base = 0.3; this.level = 0.5; this.env = 0.3;
    this.kickT = -1e9; this.kickAmp = 0; this.kickDecay = 200;
    this.bursts = Array.from({ length: MAX_BURSTS }, () => ({ t: -1e9, c: 0.5, amp: 0 })); this.bi = 0; this.lastBurst = -1e9;
    this.sparks = Array.from({ length: MAX_SPARKS }, () => ({ t: -1e9, x: 0, amp: 0 })); this.si = 0;
    this.melPos = 0.5; this.melInt = 0; this.melTarget = 0.5; this.melConf = 0;
    this.dropT = -1e9; this.dropGlow = 0;
    this.burstCol = [0, 0, 0]; this.sparkCol = [0, 0, 0]; this.melCol = [0, 0, 0]; this.tmp = [0, 0, 0];
    this.now = 0; this.pulse = 0;
  }

  // ------------------------------------------------ eventos (chegam da análise ou do agendador de batidas)
  kick(t, amp) {
    if (t - this.kickT < 220) return false;
    this.kickT = t; this.kickAmp = clamp(amp); return true;
  }
  snare(t, amp) {
    if (t - this.lastBurst < 150) return false;
    this.lastBurst = t;
    const b = this.bursts[this.bi]; this.bi = (this.bi + 1) % MAX_BURSTS;
    // nasce alternando dos dois lados do meio, com um pouco de acaso (a fita não "pisca igual")
    b.t = t; b.amp = clamp(amp); b.c = (this.bi % 2 ? 0.3 : 0.7) + (Math.random() - 0.5) * 0.2;
    return true;
  }
  hat(t, amp, n = 2) {
    for (let k = 0; k < n; k++) { const s = this.sparks[this.si]; this.si = (this.si + 1) % MAX_SPARKS; s.t = t; s.x = Math.random(); s.amp = clamp(amp) * (0.6 + 0.4 * Math.random()); }
  }
  melody(midi, conf) { this.melConf = conf; if (conf > 0.25) this.melTarget = clamp((midi - 50) / 30); }
  drop(t) { if (t - this.dropT < 6000) return; this.dropT = t; }
  /** Troca de trecho agendada para o instante `t` (tempo forte); kind: 'section' | 'drop' | 'song'. */
  schedule(t, kind) { this.pending = { t, kind }; }

  // ------------------------------------------------ quadro
  /**
   * now: ms; s: { valence, agitation, energy, conf, level, buildup, loudRel }; p: ajustes (pulseIntensity).
   */
  frame(now, s, p) {
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0; this.last = now; this.now = now;
    // posição nas réguas: com pouca confiança fica perto do meio; drop e subida empurram para a ponta intensa
    const k = clamp(s.conf / 0.35);
    const v = 0.5 + (s.valence - 0.5) * k;
    let a = 0.4 + (s.agitation - 0.4) * k;
    a += (1 - a) * (0.45 * this.dropGlow + 0.2 * s.buildup);
    paletteFor(v, a, this.tgt);

    // troca de trecho: no instante agendado, a paleta atual vai para a nova em ~0,45 s (drop: 0,12 s; música nova: 1,5 s)
    if (this.pending && now >= this.pending.t) {
      const kind = this.pending.kind; this.pending = null;
      for (let j = 0; j < 3; j++) { this.from[j][0] = this.pal[j][0]; this.from[j][1] = this.pal[j][1]; this.from[j][2] = this.pal[j][2]; }
      this.fadeT = now; this.fadeDur = kind === 'drop' ? 120 : kind === 'song' ? 1500 : 450;
      if (kind === 'drop') this.drop(now);
      this.followTau = 1.5; // depois do salto, termina de se acomodar mais depressa por uns segundos
    }
    if (this.fadeDur && now - this.fadeT < this.fadeDur) {
      const x = (now - this.fadeT) / this.fadeDur, e = x * x * (3 - 2 * x);
      for (let j = 0; j < 3; j++) lerp3(this.pal[j], this.from[j], this.tgt[j], e);
    } else {
      this.fadeDur = 0;
      const kf = 1 - Math.exp(-dt / this.followTau);
      for (let j = 0; j < 3; j++) for (let c = 0; c < 3; c++) this.pal[j][c] += (this.tgt[j][c] - this.pal[j][c]) * kf;
      this.followTau = Math.min(6, this.followTau + dt * 1.5);
    }
    for (let j = 0; j < 3; j++) this.dip[j] = dipBetween(this.pal[j], this.pal[(j + 1) % 3]);

    // drop: brilho que decai em ~0,5 s e movimento forte por ~2 s
    const sinceDrop = now - this.dropT;
    this.dropGlow = sinceDrop >= 0 && sinceDrop < 4000 ? Math.exp(-sinceDrop / 1200) : 0;
    const e = s.energy;
    const speed = 0.012 + 0.11 * e + 0.25 * s.buildup + 0.35 * this.dropGlow;
    this.phase = (this.phase + dt * speed) % 1;

    // dinâmica: nível do trecho (lento) e volume do momento (rápido: sobe em 30 ms, desce em 250 ms)
    this.level = ema(this.level, s.loudRel, dt, s.loudRel > this.level ? 0.03 : 0.25);
    const baseT = (0.2 + 0.34 * e + 0.16 * s.level) * (0.7 + 0.45 * this.level) + 0.14 * s.buildup;
    this.base = ema(this.base, baseT, dt, 0.35);
    const base = clamp(this.base, 0.04, 0.7);

    // bumbo: pulso na fita inteira. Música calma = pulso discreto e mais longo; intensa = firme e curto
    const amp = clamp((p.pulseIntensity ?? 50) / 100) * 1.3;
    this.kickDecay = 80 + 260 * (1 - e);
    const sk = now - this.kickT;
    this.pulse = sk >= 0 && sk < 1500 ? this.kickAmp * Math.exp(-sk / this.kickDecay) * (0.25 + 0.75 * e) : 0;
    this.env = clamp(base + (1 - base) * clamp(amp * this.pulse) + 0.5 * this.dropGlow * Math.exp(-sinceDrop / 500));
    this.layerAmp = clamp(0.35 + 0.65 * amp);

    // subida: brilhos extras aleatórios (densidade cresce com a subida)
    if (s.buildup > 0.25 && Math.random() < s.buildup * dt * 30) this.hat(now, 0.4 + 0.5 * s.buildup, 1);

    // melodia: o ponto anda até a nota (~80 ms) e some quando não há melodia clara
    this.melPos = ema(this.melPos, this.melTarget, dt, 0.08);
    this.melInt = ema(this.melInt, this.melConf > 0.25 ? this.melConf : 0, dt, 0.25);

    // cores das camadas
    towardWhite(this.burstCol, this.pal[1], 0.4);
    towardWhite(this.sparkCol, this.pal[2], 0.55);
    towardWhite(this.melCol, this.pal[0], 0.25);
    return this;
  }

  /** Cor do ponto x (0..1) da fita. Escreve em out[0..2] (0..255, sem o "Brilho" da pessoa). */
  render(x, out) {
    // clima: paleta em ciclo pela fita (curva em S entre as cores; escurece entre matizes distantes)
    const q = ((x + this.phase) % 1) * 3, i = Math.floor(q) % 3, f = q - Math.floor(q);
    const A = this.pal[i], B = this.pal[(i + 1) % 3], t = f * f * (3 - 2 * f);
    const k = this.env * (1 - this.dip[i] * 4 * t * (1 - t));
    let r = (A[0] + (B[0] - A[0]) * t) * k, g = (A[1] + (B[1] - A[1]) * t) * k, b = (A[2] + (B[2] - A[2]) * t) * k;
    const now = this.now, la = this.layerAmp;
    // caixa: onda clara que se espalha a partir do ponto em que nasceu
    for (let j = 0; j < MAX_BURSTS; j++) {
      const bu = this.bursts[j], age = now - bu.t;
      if (age < 0 || age > 600) continue;
      const I = bu.amp * Math.exp(-age / 170) * la, rad = 0.04 + age * 0.0011, d = Math.abs(x - bu.c);
      const ring = Math.exp(-Math.pow((d - rad) / 0.05, 2)) + 0.35 * Math.exp(-Math.pow(d / (rad + 0.02), 2));
      const w = I * ring * 0.85;
      r += this.burstCol[0] * w; g += this.burstCol[1] * w; b += this.burstCol[2] * w;
    }
    // chimbal: brilhos curtos
    for (let j = 0; j < MAX_SPARKS; j++) {
      const sp = this.sparks[j], age = now - sp.t;
      if (age < 0 || age > 300) continue;
      const d = (x - sp.x) / 0.014;
      if (d > 3 || d < -3) continue;
      const w = sp.amp * Math.exp(-age / 70) * Math.exp(-d * d) * 0.9 * la;
      r += this.sparkCol[0] * w; g += this.sparkCol[1] * w; b += this.sparkCol[2] * w;
    }
    // melodia: ponto de luz que anda com a nota
    if (this.melInt > 0.02) {
      const d = (x - this.melPos) / 0.07, w = this.melInt * 0.55 * Math.exp(-d * d) * (0.5 + 0.5 * this.env);
      r += this.melCol[0] * w; g += this.melCol[1] * w; b += this.melCol[2] * w;
    }
    out[0] = r > 255 ? 255 : r; out[1] = g > 255 ? 255 : g; out[2] = b > 255 ? 255 : b;
    return out;
  }

  /** As 3 cores atuais (para a tela). */
  palette() { return this.pal.map(c => c.map(v => Math.round(clamp(v, 0, 255)))); }
}
