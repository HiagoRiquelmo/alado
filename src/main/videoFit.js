'use strict';
// Vídeo do papel de parede na resolução do monitor. Um vídeo 4K num monitor 1080p decodifica 4× mais pixels do que a
// tela mostra: medido com o mesmo vídeo, 203 MB de memória em 4K contra 63 MB em 1080p, sem diferença visível.
// Quando o vídeo é bem maior do que o monitor precisa, o app toca uma cópia do tamanho certo, feita uma vez em segundo
// plano pelo codificador de vídeo do próprio Windows (Media Foundation, transcode.ps1). O original fica intacto: monitor
// trocado por um maior volta a usar o original e gera outra cópia. Cópias em biblioteca/otimizados/<id>-<L>x<A>.mp4.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { isMp4 } = require('./library');
const { samePath } = require('../common/files');

const SCRIPT = path.join(__dirname, 'transcode.ps1');
// só vale a pena com ganho de verdade: o vídeo precisa ter pelo menos 1,5× os pixels que o monitor pede
const MIN_SAVING = 1.5;

/** Lê largura, altura, quadros por segundo e duração do vídeo de um MP4/MOV (caixas moov/trak). null se não der. */
function probeMp4(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const read = (pos, len) => { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b; };
    // caixas de primeiro nível até achar a moov (pode vir antes ou depois dos dados do vídeo)
    let pos = 0, moov = null;
    while (pos + 8 <= size) {
      const h = read(pos, 16);
      let len = h.readUInt32BE(0), hdr = 8;
      if (len === 1) { len = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (len === 0) len = size - pos;
      if (len < hdr) return null;
      if (h.toString('latin1', 4, 8) === 'moov') { if (len > 64 * 1024 * 1024) return null; moov = read(pos + hdr, len - hdr); break; }
      pos += len;
    }
    if (!moov) return null;
    const boxes = (buf, start = 0, end = buf.length) => {
      const out = [];
      for (let p = start; p + 8 <= end;) {
        const len = buf.readUInt32BE(p);
        if (len < 8 || p + len > end) break;
        out.push({ type: buf.toString('latin1', p + 4, p + 8), start: p + 8, end: p + len });
        p += len;
      }
      return out;
    };
    const child = (buf, box, type) => boxes(buf, box.start, box.end).find(b => b.type === type);
    for (const trak of boxes(moov).filter(b => b.type === 'trak')) {
      const mdia = child(moov, trak, 'mdia');
      const hdlr = mdia && child(moov, mdia, 'hdlr');
      if (!hdlr || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
      const tkhd = child(moov, trak, 'tkhd'), mdhd = child(moov, mdia, 'mdhd');
      const stbl = (() => { const minf = child(moov, mdia, 'minf'); return minf && child(moov, minf, 'stbl'); })();
      const stts = stbl && child(moov, stbl, 'stts');
      if (!tkhd || !mdhd) return null;
      // tkhd: largura e altura em ponto fixo 16.16 nos últimos 8 bytes
      const width = moov.readUInt32BE(tkhd.end - 8) >>> 16, height = moov.readUInt32BE(tkhd.end - 4) >>> 16;
      const v1 = moov[mdhd.start] === 1;
      const timescale = moov.readUInt32BE(mdhd.start + (v1 ? 20 : 12));
      const duration = v1 ? Number(moov.readBigUInt64BE(mdhd.start + 24)) : moov.readUInt32BE(mdhd.start + 16);
      // stts: primeira duração de quadro (vídeos de papel de parede têm ritmo constante)
      const delta = stts && moov.readUInt32BE(stts.start + 4) > 0 ? moov.readUInt32BE(stts.start + 12) : 0;
      const fps = delta ? Math.round(timescale / delta) : 30;
      if (!width || !height || !timescale) return null;
      return { width, height, fps: Math.min(Math.max(fps, 1), 120), seconds: duration / timescale };
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

const even = n => Math.max(2, Math.round(n / 2) * 2);

/**
 * Tamanho que o vídeo precisa ter para encher (cover) ou caber (contain) no maior dos monitores, em pixels reais.
 * zoom: quanto a pessoa aumentou/esticou a imagem na prévia (2 = o dobro: precisa do dobro de detalhe).
 * null quando o vídeo já é do tamanho certo (ou menor): toca o original.
 */
function targetSize(video, displays, fit, zoom = 1) {
  let scale = 0;
  for (const d of displays) {
    const w = d.bounds.width * (d.scaleFactor || 1), h = d.bounds.height * (d.scaleFactor || 1);
    const s = fit === 'contain' ? Math.min(w / video.width, h / video.height) : Math.max(w / video.width, h / video.height);
    scale = Math.max(scale, s * Math.max(1, zoom || 1));
  }
  if (!scale || scale * scale * MIN_SAVING > 1) return null;
  return { width: even(video.width * scale), height: even(video.height * scale) };
}

class VideoFit {
  constructor(libraryDir) {
    this.dir = path.join(libraryDir, 'otimizados');
    this.running = null;   // caminho da cópia sendo feita agora
    this.queue = Promise.resolve();
    this.failed = new Set(); // não tenta de novo nesta abertura do app
  }

  copyPath(id, size) { return path.join(this.dir, `${id}-${size.width}x${size.height}.mp4`); }

  /** Cópias já feitas de um item (qualquer tamanho). */
  copiesOf(id) {
    try { return fs.readdirSync(this.dir).filter(f => f.startsWith(id + '-') && f.endsWith('.mp4')).map(f => path.join(this.dir, f)); }
    catch { return []; }
  }
  removeCopies(id) { for (const f of this.copiesOf(id)) try { fs.rmSync(f, { force: true }); } catch {} }
  /** Sobras de uma cópia interrompida (app fechado no meio) e cópias de itens que saíram da biblioteca. */
  tidy(liveIds) {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const f of names) {
      const id = f.split('-')[0];
      if (f.startsWith('parcial-') || !liveIds.has(id)) try { fs.rmSync(path.join(this.dir, f), { force: true }); } catch {}
    }
  }

  /**
   * O que o papel de parede deve tocar para este item: { file, pending }. pending = existe uma cópia melhor a fazer
   * (quem chama toca o original agora e chama make() quando quiser).
   */
  pick(item, file, displays, fit, zoom = 1) {
    if (!item || !isMp4(item.ext)) return { file };
    const video = this.probe(file);
    const size = video && targetSize(video, displays, fit, zoom);
    if (!size) return { file };
    const copy = this.copyPath(item.id, size);
    if (fs.existsSync(copy)) return { file: copy };
    if (this.failed.has(copy) || this.running === copy) return { file };
    return { file, pending: { item, src: file, copy, size, video } };
  }

  /** probeMp4 lembrado por arquivo (mesmo tamanho e data): a aba Papel de Parede pergunta o estado a cada 5 s. */
  probe(file) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    const key = `${file}|${st.size}|${st.mtimeMs}`;
    if (this.probeKey !== key) { this.probeKey = key; this.probeValue = probeMp4(file); }
    return this.probeValue;
  }

  /** Situação da cópia na resolução do monitor, para a aba mostrar: null (não é MP4), 'not-needed' (o vídeo já
   *  cabe no monitor), 'in-use' (é ela que está tocando), 'ready', 'making', 'pending' ou 'failed'. */
  state(item, file, displays, fit, zoom, playing) {
    if (!item || !isMp4(item.ext)) return null;
    const video = this.probe(file);
    const size = video && targetSize(video, displays, fit, zoom);
    if (!size) return 'not-needed';
    const copy = this.copyPath(item.id, size);
    if (samePath(playing, copy)) return 'in-use';
    if (fs.existsSync(copy)) return 'ready';
    if (this.running === copy) return 'making';
    return this.failed.has(copy) ? 'failed' : 'pending';
  }

  /**
   * Faz a cópia (uma por vez, prioridade baixa; as outras esperam a vez). Resolve com o caminho dela ou null.
   * wanted(): chegada a vez, ela ainda serve? (a pessoa pode ter trocado ou excluído o vídeo enquanto esperava)
   */
  make(job, wanted = () => true) {
    const run = this.queue.then(() => {
      if (fs.existsSync(job.copy)) return job.copy;
      return this.failed.has(job.copy) || !wanted() || !fs.existsSync(job.src) ? null : this.encode(job);
    }).catch(e => { console.error('Papel de parede (cópia):', e.message); this.running = null; return null; });
    this.queue = run;
    return run;
  }

  /** Para a cópia deste item que está sendo feita e espera o codificador soltar o vídeo original (para poder excluir). */
  async cancel(id) {
    const job = this.encoding;
    if (job?.id !== id) return;
    job.cancelled = true;
    try { job.proc.kill(); } catch {}
    await job.finished;
  }

  encode({ item, src, copy, size, video }) {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, 'parcial-' + path.basename(copy)); // fora do padrão <id>-*: removeCopies não apaga
    // ~0,17 bit por pixel: o mesmo nível de qualidade que o original 4K tem por pixel (SSIM 0,99 contra o original
    // reduzido); nunca mais do que o próprio original
    const srcBitrate = video.seconds > 0 ? fs.statSync(src).size * 8 / video.seconds : Infinity;
    this.running = copy;
    const bitrate = Math.round(Math.max(4e6, Math.min(size.width * size.height * video.fps * 0.17, srcBitrate)));
    const job = this.encoding = { id: item.id };
    return job.finished = new Promise(resolve => {
      const done = ok => {
        this.running = this.encoding = null;
        if (ok && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
          try { this.removeCopies(item.id); fs.renameSync(tmp, copy); return resolve(copy); } catch {}
        }
        try { fs.rmSync(tmp, { force: true }); } catch {}
        if (!job.cancelled) this.failed.add(copy);
        resolve(null);
      };
      let p;
      try {
        p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
          '-In', src, '-Out', tmp, '-W', String(size.width), '-H', String(size.height), '-Fps', String(video.fps), '-Bitrate', String(bitrate)],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch { return done(false); }
      job.proc = p;
      try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
      let out = '';
      p.stdout.on('data', d => { out += d; });
      p.stderr.on('data', d => { out += d; });
      const timer = setTimeout(() => { try { p.kill(); } catch {} }, 10 * 60 * 1000);
      p.on('error', () => { clearTimeout(timer); done(false); });
      p.on('exit', code => {
        clearTimeout(timer);
        if (code !== 0) console.error(`Papel de parede: cópia na resolução do monitor falhou (${code}): ${out.trim().slice(-300)}`);
        done(code === 0 && /\bok\b/.test(out));
      });
    });
  }
}

module.exports = { VideoFit, probeMp4, targetSize };
