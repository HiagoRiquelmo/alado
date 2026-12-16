// MOTOR MUSICAL — PROCESSADOR DE ÁUDIO (AudioWorklet)
// Roda na thread de áudio do navegador, separada da interface: os timers e quadros do app não atrasam a análise.
// Junta o som em mono, passa ao núcleo (core.js) e manda os registros para a thread principal: na hora, se houve
// um ataque (bumbo, caixa, chimbal) ou nota nova; senão de 2 em 2 passos (~10 ms).
import { Core, REC } from './core.js';

const BATCH = 2;

class AladoMusic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.core = new Core(sampleRate);
    this.mono = new Float32Array(128);
    this.buf = new Float32Array(REC * 8); this.n = 0; this.harm = null;
    this.core.onHop = (r, h) => {
      if (this.n >= 8) this.flush();
      this.buf.set(r, this.n * REC); this.n++;
      if (h) this.harm = Float32Array.from(h);
      if (r[1] || h || this.n >= BATCH) this.flush();
    };
  }
  flush() {
    if (!this.n) return;
    const r = this.buf.slice(0, this.n * REC);
    const msg = { r, n: this.n, h: this.harm };
    this.port.postMessage(msg, this.harm ? [r.buffer, this.harm.buffer] : [r.buffer]);
    this.n = 0; this.harm = null;
  }
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length) {
      const m = this.mono, a = ch[0], b = ch[1] || ch[0], len = a.length;
      if (m.length !== len) this.mono = new Float32Array(len);
      for (let i = 0; i < len; i++) this.mono[i] = 0.5 * (a[i] + b[i]);
      this.core.push(this.mono, currentTime);
    }
    return true;
  }
}

registerProcessor('alado-music', AladoMusic);
