// Ambiente da Tela: em vez de rodar um efeito, captura a tela do PC e manda para os LEDs as cores que estão
// embaixo de cada um (uma explosão clara no jogo acende o setup; uma cena escura apaga).
// Tem a mesma interface do EffectFrame (setParam, setSpeed, setPaused, setFull, setGather, destroy), então o
// EffectRunner troca um pelo outro sem o resto do app perceber. A imagem capturada nunca sai deste processo.
// Os parâmetros (e seus padrões) vêm do <meta> de effects/Basicos/Ambiente da Tela.html.
//
// Caminho de um quadro: a única captura é a nativa (src/capture/dxgiCapture.js, DXGI Desktop
// Duplication). A placa de vídeo reduz a tela a uma miniatura de ~120×68 e só ela chega aqui; daqui sai só uma cor
// por LED. A prévia da aba Ambientação (ledPreview.js) desenha a mesma miniatura como uma grade de pontos.
import { CANVAS_W as W, CANVAS_H as H } from './canvas.js';
import { sameBytes } from '../../common/frames.mjs';
import { MusicEngine } from './music/engine.js';
import { t } from './i18n.js';

// "Detalhe" (barra de 1 a 100): tamanho da miniatura em que a tela é reduzida — cada pixel dela é a média de
// uma região, e ampliar de volta com suavização espalha essa média sob os LEDs. 1 = uma cor só (1×1); 100 = 96×60.
// A curva deixa os pontos antigos no mesmo lugar: Baixo (16×10) ≈ 25, Médio (40×25) = 50, Alto (96×60) = 100.
const OLD_DETAIL = { 'Uma cor só': 1, 'Baixo': 25, 'Médio': 50, 'Alto': 100 }; // i18n-dado: valores da lista antiga
/** Detalhe como número 1–100; aceita os nomes da lista antiga (presets e perfis salvos antes da v2.8). */
export function detailValue(v) {
  if (typeof v === 'string' && v in OLD_DETAIL) return OLD_DETAIL[v];
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(1, Math.min(100, Math.round(n))) : 50;
}
function detailSize(v) {
  const k = (detailValue(v) - 1) / 99;
  const sw = Math.max(1, Math.round(1 + 95 * Math.pow(k, 1.3)));
  return [sw, Math.max(1, Math.round(sw * 10 / 16))];
}
// suavização entre quadros: deixou de ser ajuste e ficou fixa no antigo padrão
const SMOOTHING = 0.35;
// redução com média de verdade; mudar o tamanho de um canvas zera este ajuste, então vale de novo a cada mudança
const smooth = c => { c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; };

// "Reagir ao som" tem duas funções: 'Nenhuma' (Tela: os LEDs copiam o monitor) e 'Som do PC' (só a música).
// Os valores guardados são os do <meta values> do efeito, iguais em qualquer idioma.
export const isSoundMode = p => p.react === 'Som do PC'; // i18n-dado
/** Ajustes de cada função; as telas (Ambiente da Tela e Iluminação) mostram 'react' e só os da função escolhida. */
export const SCREEN_PARAMS = {
  image: ['detail', 'saturation', 'brightness', 'captureRate'],
  sound: ['reactBrightness', 'pulseIntensity'],
  calib: ['biasValence', 'biasEnergy'] // biasEnergy = "Calibrar Calmo ↔ Raiva" (chave antiga, ajuste salvo vale)
};
// teto da captura nativa (quadros por segundo); o ajuste "Taxa de captura" escolhe 30, 60 ou 120
const RATES = [30, 60, 120];
const captureRate = p => (RATES.includes(Number(p.captureRate)) ? Number(p.captureRate) : 60);
// variação mínima (em 0–255, por canal) para um quadro de tela ir aos LEDs: abaixo disso o olho não vê diferença
// e o envio (HID, rede) seria trabalho jogado fora
const SEND_DELTA = 2;
// captura nativa caiu ou não subiu (área de trabalho bloqueada, UAC, monitor trocado): tenta de novo neste intervalo
const RETRY_MS = 3000;

export const screenParamShown = (name, p) => name === 'react' || (isSoundMode(p) ? [...SCREEN_PARAMS.sound, ...SCREEN_PARAMS.calib] : SCREEN_PARAMS.image).includes(name);

// A captura é um processo só: desligar e ligar rápido deixa duas fontes vivas por um instante, e só a última que pediu
// pode pará-la.
let captureOwner = null;

export class ScreenFrame {
  constructor(_container, { cfg = {}, onFrame, onSamples, onConsole }) {
    this.fps = cfg.captureFps || 30;
    this.p = { ...cfg.params };
    this.on = { onFrame, onSamples, onConsole };
    this.full = !!cfg.full; this.gather = cfg.gather || null; this.paused = !!cfg.paused;
    this.dirty = true; // processa uma vez mesmo pausado (efeito recém-escolhido, layout ou ajuste mudou)
    this.state = null; this.lastSent = null; this.dead = false;
    this.viewV = 0; // sobe a cada miniatura nova: a prévia (ledPreview.js) só redesenha quando muda
    this.small = document.createElement('canvas');
    this.smallCtx = this.small.getContext('2d', { willReadFrequently: true });
    smooth(this.smallCtx);
    if (this.musicOnly) this.syncSound(); else this.start();
    this.loop();
  }

  /**
   * "Som do PC": as luzes contam SÓ a música. O fundo é neutro (preto) — antes as cores da tela (papel de parede do
   * Windows, janelas) vazavam para os LEDs por baixo da paleta. Nesse modo a captura da tela nem roda.
   */
  get musicOnly() { return isSoundMode(this.p); }

  /** Liga/desliga a captura da tela conforme o modo (só imagem ↔ só música) e a pausa. */
  syncCapture() {
    if (this.dead) return;
    if (this.wantsScreen) { if (!this.capturing) this.start(); return; }
    clearTimeout(this.retry);
    if (this.capturing) this.stopCapture();
    if (this.musicOnly) this.forgetImage();
  }

  // Captura nativa DXGI (src/capture/dxgiCapture.js): baixa latência, a placa de vídeo faz a média. É a única:
  // se não subir (área de trabalho bloqueada, UAC, Área de Trabalho Remota), avisa no console e tenta de novo.
  // A partida é assíncrona: se a pessoa trocar para "Som do PC" (ou desligar) no meio dela, a captura que acabou de
  // subir é devolvida na hora — antes ela ficava rodando escondida (CPU e placa de vídeo) até fechar o app.
  // Pausado, só falta captura se ainda não veio nenhum quadro (app aberto já pausado): o último continua valendo para
  // quem mexer nos ajustes durante a pausa.
  get wantsScreen() { return !this.dead && !this.musicOnly && (!this.paused || !this.hasFrame); }
  async start() {
    if (this.starting) return; // syncCapture chamado de novo enquanto a partida anterior não terminou
    this.starting = true;
    try { await this.startNow(); } finally { this.starting = false; }
  }
  async startNow() {
    if (!this.wantsScreen) return;
    clearTimeout(this.retry);
    try {
      // a captura nativa lê cada quadro assim que o Windows o apresenta, até o teto da "Taxa de captura" (o laço
      // daqui, a this.fps, só cobre ajustes mudados com a tela parada e a reação ao som)
      captureOwner = this;
      const r = await window.api.screen.startNative(captureRate(this.p));
      if (!this.wantsScreen) { if (r?.ok) this.releaseCapture(); return; }
      if (r?.ok) {
        this.capturing = true;
        this.native ||= document.createElement('canvas');
        this.nativeCtx ||= this.native.getContext('2d');
        this.offFrame = window.api.screen.onFrame(f => this.onNativeFrame(f));
        this.offStatus = window.api.screen.onNativeStatus(s => {
          if (s.ok || this.dead || !this.capturing) return;
          this.stopCapture();
          this.forgetImage();
          this.on.onConsole?.({ level: 'warn', msg: t('screen.nativeStopped', { error: s.error }) });
          this.retryLater();
        });
        return;
      }
      this.on.onConsole?.({ level: 'warn', msg: t('screen.nativeUnavailable', { error: r?.error || '?' }) });
    } catch (e) { this.on.onConsole?.({ level: 'warn', msg: t('screen.nativeUnavailable', { error: e.message || '?' }) }); }
    this.retryLater();
  }

  retryLater() {
    clearTimeout(this.retry);
    if (this.wantsScreen) this.retry = setTimeout(() => this.start(), RETRY_MS);
  }

  /** Quadro novo da captura nativa: processa na hora (menor atraso entre a tela e os LEDs). */
  onNativeFrame(f) {
    if (this.dead || !this.capturing) return;
    if (this.native.width !== f.w || this.native.height !== f.h) { this.native.width = f.w; this.native.height = f.h; }
    this.nativeCtx.putImageData(new ImageData(new Uint8ClampedArray(f.data.buffer, f.data.byteOffset, f.w * f.h * 4), f.w, f.h), 0, 0);
    this.hasFrame = true;
    if (this.paused) { this.dirty = true; this.syncCapture(); } // abriu já pausado: este quadro basta
    else if (this.gather || this.full) { this.dirty = false; this.process(); }
  }

  stopCapture() { this.offFrame?.(); this.offStatus?.(); this.offFrame = this.offStatus = null; this.capturing = false; this.releaseCapture(); }
  releaseCapture() { if (captureOwner === this) { captureOwner = null; window.api.screen.stopNative(); } }
  forgetImage() { this.native = this.nativeCtx = null; this.hasFrame = false; }

  /**
   * Som do PC (modo "Som do PC"): o Chromium só entrega o som do sistema junto de uma captura de tela, então pede uma
   * de 32×18 a 1 quadro/s e descarta a imagem na hora. Não é captura de tela: a tela vem só da captura nativa.
   */
  async audio() {
    const id = await window.api.screen.source();
    const s = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } },
      video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 32, maxHeight: 18, maxFrameRate: 1 } } });
    s.getVideoTracks().forEach(t => t.stop());
    return s;
  }

  // timer: com a janela minimizada o Chromium seguraria um requestAnimationFrame em ~1 por segundo.
  // Os quadros da tela já chegam prontos (onNativeFrame); o timer só cobre ajuste mudado e a reação ao som.
  loop() {
    const step = () => {
      if (this.dead) return;
      // modo Som: 60 quadros/s para as camadas que se movem (ondas, brilhos, melodia); batidas e trocas de trecho
      // não esperam o quadro — o motor musical acorda o envio na hora (onWake)
      const ms = 1000 / (this.musicOnly ? 60 : this.fps);
      const t0 = performance.now();
      const music = this.musicOnly;
      const ready = music || this.hasFrame;
      // com a tela parada não chega quadro novo, mas a cor ainda precisa mexer: reação ao som, e o fim de uma transição
      // suavizada — sem repetir um quadro recém-processado
      const due = this.dirty || ((this.sound || this.settling) && !this.paused && t0 - (this.lastProcess || 0) > ms * 0.8);
      if (ready && due && (this.gather || this.full)) { this.dirty = false; this.process(true); }
      // ninguém lendo a imagem (sem dispositivos, ou só o mixer na tela): o clima da música segue atualizando
      else if (this.sound && !this.paused && !(this.gather || this.full)) this.sound.state(this.p);
      this.timer = setTimeout(step, Math.max(1, ms - (performance.now() - t0)));
    };
    step();
  }

  /** Liga a análise do som só enquanto um modo de reação estiver escolhido. */
  async syncSound() {
    clearTimeout(this.soundRetry);
    if (this.dead || this.soundStarting) return; // um pedido por vez: o que está em andamento confere o modo no fim
    if (!this.musicOnly) { if (this.sound) this.stopSound(); return; }
    if (this.sound) return;
    this.soundStarting = true;
    const s = await this.audio().catch(e => { console.warn('Som do PC:', e?.message || e); return null; });
    this.soundStarting = false;
    if (s && (this.dead || !this.musicOnly)) { s.getTracks().forEach(t => t.stop()); return; }
    // sem som (Windows ainda abrindo, saída de áudio trocada): tenta de novo, como a captura da tela
    if (!s?.getAudioTracks().length) { if (!this.dead && this.musicOnly) this.soundRetry = setTimeout(() => this.syncSound(), RETRY_MS); return; }
    s.getAudioTracks()[0].onended = () => { if (this.audioStream === s) { this.stopSound(); this.soundRetry = setTimeout(() => this.syncSound(), RETRY_MS); } };
    this.audioStream = s;
    this.audioCtx = new AudioContext();
    if (this.paused) this.audioCtx.suspend();
    this.sound = new MusicEngine(this.audioCtx, this.audioCtx.createMediaStreamSource(s));
    this.sound.onWake(() => {
      if (this.dead || this.paused || !this.musicOnly || !(this.gather || this.full)) return;
      if (performance.now() - (this.lastProcess || 0) < 4) return;
      this.process();
    });
  }
  stopSound() {
    this.sound?.destroy(); this.sound = null;
    this.audioCtx?.close(); this.audioCtx = null;
    this.audioStream?.getTracks().forEach(t => t.stop()); this.audioStream = null;
  }

  /** Para a tela do Ambiente da Tela: se há som capturado e o clima que o detector está ouvindo. */
  get reactInfo() {
    const s = this.audioStream;
    return { audio: !!s?.getAudioTracks().length, ...(this.sound?.info || {}) };
  }

  /** still: a tela está parada (nenhum quadro novo); a cor final vai exata, sem a folga de SEND_DELTA. */
  process(still = false) {
    this.lastProcess = performance.now();
    if (this.musicOnly) { this.processMusic(); return; }
    if (!this.native) return;
    const [sw, sh] = detailSize(this.p.detail);
    if (this.small.width !== sw || this.small.height !== sh) { this.small.width = sw; this.small.height = sh; smooth(this.smallCtx); }
    // a miniatura já é a média feita pela placa de vídeo (~120×68): só falta chegar ao "Detalhe" escolhido. Os LEDs
    // leem direto dela (poucos KB); a prévia, com alguém olhando (full), desenha a mesma miniatura em pontos.
    this.smallCtx.drawImage(this.native, 0, 0, sw, sh);
    this.viewV++;
    if (this.gather) this.sendSamples(this.smallCtx.getImageData(0, 0, sw, sh).data, sw, sh, still);
  }

  /**
   * "Som do PC": cada LED recebe a cor do motor musical (music/expression.js) na posição horizontal dele, vezes o
   * "Brilho" da pessoa e a presença da música (sem música, os LEDs apagam devagar). A tela não entra.
   * Vai como quadro de tempo real: o limite de ~33 envios/s dos efeitos descartaria justamente o quadro da batida.
   */
  processMusic() {
    const re = this.sound && !this.paused ? this.sound.state(this.p) : null;
    const k = re ? Math.max(0.05, Math.min(1, (this.p.reactBrightness ?? 100) / 100)) * (re.presence ?? 1) : 0;
    const m = this.mc || (this.mc = [0, 0, 0]);
    if (this.gather) {
      const { v, idx } = this.gather, xs = this.ledX(), out = new Uint8Array(idx.length * 3);
      for (let i = 0, o = 0; i < idx.length; i++, o += 3) {
        if (idx[i] < 0 || !k) continue; // LED fora do layout (ou sem música): apagado
        re.render(xs[i], m);
        for (let c = 0; c < 3; c++) out[o + c] = Math.round(Math.min(255, m[c] * k));
      }
      this.send(v, out);
    }
    if (this.full) {
      // prévia: a mesma paleta de ponta a ponta (uma coluna por x, repetida nas linhas)
      const img = this.musicImg || (this.musicImg = new ImageData(W, H)), d = img.data, row = W * 4;
      for (let x = 0; x < W; x++) {
        if (k) re.render(x / W, m); else m[0] = m[1] = m[2] = 0;
        const i = x * 4; d[i] = m[0] * k; d[i + 1] = m[1] * k; d[i + 2] = m[2] * k; d[i + 3] = 255;
      }
      for (let y = 1; y < H; y++) d.copyWithin(y * row, 0, row);
      this.on.onFrame?.(new Uint8ClampedArray(d));
    }
  }

  /** Posição horizontal (0..1) de cada LED na tabela de amostragem atual. */
  ledX() {
    if (this.ledXv === this.gather.v) return this.ledXs;
    const idx = this.gather.idx, xs = new Float32Array(idx.length);
    for (let i = 0; i < idx.length; i++) if (idx[i] >= 0) xs[i] = ((idx[i] / 4) % W) / W;
    this.ledXv = this.gather.v; this.ledXs = xs;
    return xs;
  }

  /**
   * Manda as cores aos LEDs só se mudaram de forma visível (mais que SEND_DELTA em algum canal). Vão como quadro de
   * tempo real: na hora, sem o limite de ritmo dos efeitos.
   */
  send(v, out, delta = SEND_DELTA) {
    const ls = this.lastSent;
    if (ls && ls.v === v && sameBytes(ls.d, out, delta)) return;
    this.lastSent = { v, d: out };
    this.on.onSamples?.(v, out, true);
  }

  /** Para cada LED: os 4 pixels vizinhos da miniatura e o peso de cada um (mistura suave entre regiões). */
  taps(sw, sh) {
    const key = `${this.gather.v}:${sw}x${sh}`;
    if (this.tapKey === key) return this.tapList;
    const idx = this.gather.idx, list = new Float32Array(idx.length * 8);
    for (let i = 0; i < idx.length; i++) {
      if (idx[i] < 0) { list[i * 8] = -1; continue; }
      const px = idx[i] / 4, x = px % W, y = (px - x) / W;
      const fx = Math.max(0, Math.min(sw - 1, (x + 0.5) * sw / W - 0.5)), fy = Math.max(0, Math.min(sh - 1, (y + 0.5) * sh / H - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      list.set([(y0 * sw + x0) * 4, (y0 * sw + x1) * 4, (y1 * sw + x0) * 4, (y1 * sw + x1) * 4,
        (1 - ax) * (1 - ay), ax * (1 - ay), (1 - ax) * ay, ax * ay], i * 8);
    }
    this.tapKey = key; this.tapList = list;
    return list;
  }

  /** Saturação e brilho da imagem (src → dst, 3 canais a partir dos índices dados). */
  grade(src, si, dst, di) {
    const s = this.p.saturation / 100, b = this.p.brightness / 100;
    const l = 0.299 * src[si] + 0.587 * src[si + 1] + 0.114 * src[si + 2];
    for (let c = 0; c < 3; c++) dst[di + c] = Math.min(255, Math.max(0, (l + (src[si + c] - l) * s) * b));
  }

  sendSamples(small, sw, sh, still) {
    const { v, idx } = this.gather;
    const t = this.taps(sw, sh), mix = [0, 0, 0], cur = new Float32Array(idx.length * 3);
    for (let i = 0, o = 0; i < idx.length; i++, o += 3) {
      const b = i * 8;
      if (t[b] < 0) continue;
      for (let c = 0; c < 3; c++) mix[c] = small[t[b] + c] * t[b + 4] + small[t[b + 1] + c] * t[b + 5] + small[t[b + 2] + c] * t[b + 6] + small[t[b + 3] + c] * t[b + 7];
      this.grade(mix, 0, cur, o);
    }
    // suavização: acender é quase imediato (o clarão aparece na hora), apagar é gradual
    const k = SMOOTHING, st = this.state?.v === v ? this.state.d : null;
    let moving = false;
    if (st) for (let i = 0; i < cur.length; i++) {
      const d = cur[i] - st[i];
      if (Math.abs(d) < 0.5) continue; // chegou
      cur[i] = st[i] + d * (d > 0 ? 1 - k * 0.3 : 1 - k * 0.92);
      moving = true;
    }
    this.state = { v, d: cur };
    const out = new Uint8Array(cur.length);
    for (let i = 0; i < cur.length; i++) out[i] = Math.round(cur[i]); // LED fora do layout: fica 0 (apagado)
    this.send(v, out, still && !moving ? 0 : SEND_DELTA);
    this.settling = moving || (!!this.lastSent && !sameBytes(this.lastSent.d, out, 0)); // (o envio pode ter trocado a tabela de LEDs)
  }

  setParam(name, value) {
    this.p[name] = value; this.dirty = true;
    if (name === 'react') { this.syncSound(); this.syncCapture(); }
    // captura já rodando: o processo de captura aceita o teto novo num 'start' repetido, sem reiniciar
    if (name === 'captureRate' && this.capturing) window.api.screen.startNative(captureRate(this.p));
  }
  setSpeed() {}
  setPaused(paused) {
    this.paused = !!paused; this.dirty = true;
    this.syncCapture();
    // o motor musical fica como está (não precisa reaprender a música): só o áudio para de ser analisado
    if (this.paused) this.audioCtx?.suspend(); else this.audioCtx?.resume();
  }
  // full = alguém olhando: no modo Tela mantém a miniatura da prévia em dia (sem dispositivos ela não seria feita);
  // no modo Som, a paleta inteira (processMusic)
  setFull(on) { this.full = !!on; this.dirty = true; }
  setGather(gather) { this.gather = gather; this.state = null; this.lastSent = null; this.dirty = true; }
  destroy() {
    this.dead = true; clearTimeout(this.timer); clearTimeout(this.retry); clearTimeout(this.soundRetry); this.stopSound();
    if (this.capturing) this.stopCapture();
    this.forgetImage();
  }
}
