// Prévia da Ambientação (modo Tela, v2.8): o que os LEDs veem agora, como uma tela coberta por uma grade de pontos.
// Cada ponto tem a cor da miniatura que a captura já produz para os LEDs (com o Detalhe, a Saturação e o Brilho
// escolhidos): com Detalhe baixo os pontos se juntam em poucas cores, com Detalhe alto seguem a tela de perto.
// Com "Mostrar dispositivos" ligado, um contorno marca a área da tela que cada dispositivo lê, seguindo a forma real
// dos LEDs dele (v2.9: antes era uma cápsula em volta de tudo; agora um teclado vira um retângulo com os recortes das
// teclas que faltam, uma fita moldada em U vira um U).
//
// Custo: nenhuma captura extra (usa a miniatura do ScreenFrame, ~40×25 pixels). A grade (64×40 pontos no padrão) sai de
// duas cópias de imagem (cores ampliadas sem suavizar + máscara de bolinhas pronta), não de 2.560 desenhos. Redesenha
// só quando as cores da grade mudam de verdade, no máximo a 30 quadros/s, e para com a janela escondida ou o mixer na
// frente. Importante: a janela do Alado fica fora da imagem capturada, mas o Windows ainda acusa "quadro novo" quando
// ela muda — redesenhar a cada miniatura fazia um laço (redesenho → quadro novo → miniatura → redesenho) que mantinha
// a captura a 30 quadros/s com a tela parada.
import { CANVAS_W, CANVAS_H } from './canvas.js';

const FRAME_MS = 1000 / 30;
// v2.11: densidade da grade escolhida na aba (abaixo da Taxa de captura), da mais baixa à mais alta; todas em 16:10,
// a mesma proporção da tela do layout. 'high' (64×40) era a grade fixa até a v2.10 e continua o padrão.
export const DOT_DENSITIES = { low: [24, 15], medium: [40, 25], high: [64, 40], max: [96, 60] };
export const DEFAULT_DENSITY = 'high';
const gridSize = d => DOT_DENSITIES[d] || DOT_DENSITIES[DEFAULT_DENSITY];
const SCREEN = { x: 0.06, y: 0.07, w: 0.88, h: 0.86 }; // monitor dentro do palco; a sobra é a "parede" do brilho
const COLORS = {
  wall: '#05070A', bezel: '#121620', bezelLine: 'rgba(255,255,255,0.07)', screen: '#07090D',
  off: '#1A1F28', ring: 'rgba(255,255,255,0.88)', ringFill: 'rgba(255,255,255,0.05)', label: 'rgba(5,7,10,0.82)'
};

const GLOW_M = 8;      // margem (em células) da imagem do brilho: o desfoque se apaga dentro dela, sem borda dura
const GLOW_BLUR = 1.6; // desfoque do brilho, em células
const GLOW_GROW = 0.6; // quanto o brilho começa além da borda da tela, em células

const mk = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

/**
 * canvas: o <canvas> da prévia (ocupa o palco).
 * getState() → { on, frame: ScreenFrame | null, regions: [{ key, name, pts: [[x, y]] }] | null, showDevices }.
 * hidden(): true quando outra camada cobre a prévia (não desenha). Devolve { refresh, dispose }.
 */
export function createLedPreview(canvas, { getState, hidden = () => false, density = DEFAULT_DENSITY }) {
  const ctx = canvas.getContext('2d');
  let [COLS, ROWS] = gridSize(density);
  let grid = mk(COLS, ROWS), gctx = grid.getContext('2d', { willReadFrequently: true });
  let glow = mk(COLS + GLOW_M * 2, ROWS + GLOW_M * 2), wctx = glow.getContext('2d');
  let outlines = null, outlinesKey = null; // contornos e nomes dos dispositivos já desenhados (refeitos só quando mudam)
  let layer = mk(1, 1), lctx = layer.getContext('2d'), mask = mk(1, 1);
  let drawnKey = null, drawnRegions = null, last = 0, raf = 0, disposed = false;
  let gridV = -1, gridFrame = null, prevGrid = null; // última miniatura lida e as cores da grade de antes
  const GRID_DELTA = 2; // variação (0–255 por canal) abaixo da qual a grade conta como igual

  const rect = () => {
    const W = canvas.width, H = canvas.height;
    return { x: Math.round(SCREEN.x * W), y: Math.round(SCREEN.y * H), w: Math.round(SCREEN.w * W), h: Math.round(SCREEN.h * H) };
  };

  /** Máscara das bolinhas (uma por célula da grade), refeita só quando o tamanho muda. */
  function rebuild() {
    const r = rect();
    layer = mk(r.w, r.h); lctx = layer.getContext('2d');
    mask = mk(r.w, r.h);
    const m = mask.getContext('2d'), cw = r.w / COLS, ch = r.h / ROWS, rad = Math.min(cw, ch) * 0.34;
    m.fillStyle = '#fff';
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      m.beginPath(); m.arc((x + 0.5) * cw, (y + 0.5) * ch, rad, 0, Math.PI * 2); m.fill();
    }
  }

  // tamanho real em pixels (nítido em telas com escala de 125%, 150%…)
  const ro = new ResizeObserver(() => {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; rebuild(); drawnKey = null; }
  });
  ro.observe(canvas);

  /**
   * Cores da grade: a miniatura da captura ampliada para 64×40 (com média) e com Saturação/Brilho aplicados.
   * Devolve true se mudou além de GRID_DELTA desde a última vez.
   */
  function fillGrid(frame) {
    gctx.imageSmoothingEnabled = true; gctx.imageSmoothingQuality = 'high';
    gctx.clearRect(0, 0, COLS, ROWS);
    gctx.drawImage(frame.small, 0, 0, COLS, ROWS);
    const img = gctx.getImageData(0, 0, COLS, ROWS), d = img.data;
    for (let i = 0; i < d.length; i += 4) frame.grade(d, i, d, i);
    gctx.putImageData(img, 0, 0);
    let changed = !prevGrid;
    if (prevGrid) for (let i = 0; i < d.length; i++) if (Math.abs(d[i] - prevGrid[i]) > GRID_DELTA) { changed = true; break; }
    if (changed) prevGrid = new Uint8ClampedArray(d);
    return changed;
  }

  function roundRect(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }

  function draw({ on, frame, regions, showDevices }) {
    const W = canvas.width, H = canvas.height, r = rect();
    const lit = on && !!prevGrid && gridFrame === frame; // a grade já foi preenchida com esta captura (frame())
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    ctx.fillStyle = COLORS.wall; ctx.fillRect(0, 0, W, H);

    // 1. brilho na parede: a grade borrada além da moldura. v2.9: a imagem do brilho tem uma margem vazia em volta e o
    // desfoque acontece dentro dela, então o brilho se apaga aos poucos (antes terminava num retângulo de borda dura)
    if (lit) {
      const cw = r.w / COLS, ch = r.h / ROWS;
      wctx.clearRect(0, 0, glow.width, glow.height);
      wctx.imageSmoothingEnabled = true;
      wctx.filter = `blur(${GLOW_BLUR}px)`;
      wctx.drawImage(grid, GLOW_M - GLOW_GROW, GLOW_M - GLOW_GROW, COLS + GLOW_GROW * 2, ROWS + GLOW_GROW * 2);
      wctx.filter = 'none';
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.55;
      ctx.drawImage(glow, r.x - GLOW_M * cw, r.y - GLOW_M * ch, glow.width * cw, glow.height * ch);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }

    // 2. o monitor: moldura grafite e a tela escura
    const bz = Math.max(4, W * 0.011), rr = Math.max(6, W * 0.02);
    roundRect(ctx, r.x - bz, r.y - bz, r.w + bz * 2, r.h + bz * 2, rr + bz);
    ctx.fillStyle = COLORS.bezel; ctx.fill();
    ctx.lineWidth = Math.max(1, W / 900); ctx.strokeStyle = COLORS.bezelLine; ctx.stroke();
    roundRect(ctx, r.x, r.y, r.w, r.h, rr);
    ctx.fillStyle = COLORS.screen; ctx.fill();

    // 3. a grade de pontos: cores ampliadas sem suavizar (uma por célula) recortadas pela máscara de bolinhas
    lctx.globalCompositeOperation = 'source-over';
    lctx.clearRect(0, 0, layer.width, layer.height);
    if (lit) { lctx.imageSmoothingEnabled = false; lctx.drawImage(grid, 0, 0, layer.width, layer.height); }
    else { lctx.fillStyle = COLORS.off; lctx.fillRect(0, 0, layer.width, layer.height); }
    lctx.globalCompositeOperation = 'destination-in';
    lctx.drawImage(mask, 0, 0);
    ctx.save(); roundRect(ctx, r.x, r.y, r.w, r.h, rr); ctx.clip();
    ctx.drawImage(layer, r.x, r.y);
    ctx.restore();

    // 4. contornos dos dispositivos: a área que os LEDs de cada um leem, com o nome (prontos numa camada própria)
    if (showDevices && regions?.length) {
      const key = `${W}x${H}`;
      if (!outlines || outlinesKey !== key || outlines.regions !== regions) { outlines = buildOutlines(regions, r, W, H); outlinesKey = key; }
      ctx.drawImage(outlines.canvas, 0, 0);
    }
  }

  /**
   * Forma de um dispositivo: um círculo em cada LED e uma faixa grossa ligando LEDs vizinhos (até ~1,6× o espaçamento
   * típico entre eles), então os buracos entre LEDs vizinhos se fecham mas a forma segue o desenho real.
   * pts em pixels da prévia; links: pares [i, j] a ligar. Desenha com a operação de composição já escolhida.
   */
  function shape(c, pts, links, rad) {
    c.beginPath();
    for (const [x, y] of pts) { c.moveTo(x + rad, y); c.arc(x, y, rad, 0, Math.PI * 2); }
    c.fill();
    if (!links.length) return;
    c.lineWidth = rad * 2; c.lineCap = 'round';
    c.beginPath();
    for (const [i, j] of links) { c.moveTo(pts[i][0], pts[i][1]); c.lineTo(pts[j][0], pts[j][1]); }
    c.stroke();
  }

  /** Vizinhos a ligar: pares mais próximos que 1,6× a mediana da distância de cada LED ao vizinho mais perto. */
  function neighborLinks(pts) {
    const n = pts.length;
    if (n < 2) return [];
    const nn = new Float64Array(n).fill(Infinity);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
      if (d < nn[i]) nn[i] = d;
      if (d < nn[j]) nn[j] = d;
    }
    const sorted = [...nn].sort((a, b) => a - b), lim = sorted[n >> 1] * 1.6 + 0.5;
    const links = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) <= lim) links.push([i, j]);
    }
    return links;
  }

  function buildOutlines(regions, r, W, H) {
    const out = mk(W, H), o = out.getContext('2d');
    const tmp = mk(W, H), t = tmp.getContext('2d');
    const full = mk(W, H), f = full.getContext('2d');
    // o contorno segue o espaçamento dos LEDs, não a densidade dos pontos: mede sempre pela grade padrão
    const [dc, dr] = gridSize(DEFAULT_DENSITY), cw = r.w / dc, ch = r.h / dr, rad = Math.max(cw, ch) * 0.75;
    const lw = Math.max(1.5, W / 520);
    const font = Math.max(10, Math.round(W / 70));
    const labels = [];
    for (const reg of regions) {
      const pts = reg.pts.map(([px, py]) => [r.x + ((px + 0.5) / CANVAS_W) * r.w, r.y + ((py + 0.5) / CANVAS_H) * r.h]);
      const links = neighborLinks(pts);
      // preenchimento leve
      t.globalCompositeOperation = 'source-over'; t.clearRect(0, 0, W, H);
      t.fillStyle = t.strokeStyle = '#fff'; shape(t, pts, links, rad);
      t.globalCompositeOperation = 'source-in'; t.fillStyle = COLORS.ringFill; t.fillRect(0, 0, W, H);
      o.drawImage(tmp, 0, 0);
      // a linha do contorno: a forma menos ela mesma "erodida" (a interseção dela deslocada em 16 direções pela
      // espessura da linha). Encolher o raio dos círculos abria buracos entre LEDs e deixava riscos soltos por dentro.
      f.globalCompositeOperation = 'source-over'; f.clearRect(0, 0, W, H);
      f.fillStyle = f.strokeStyle = '#fff'; shape(f, pts, links, rad);
      t.globalCompositeOperation = 'source-over'; t.clearRect(0, 0, W, H);
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        t.drawImage(full, Math.cos(a) * lw, Math.sin(a) * lw);
        t.globalCompositeOperation = 'destination-in';
      }
      t.globalCompositeOperation = 'source-over';
      f.globalCompositeOperation = 'destination-out'; f.drawImage(tmp, 0, 0);
      f.globalCompositeOperation = 'source-in'; f.fillStyle = COLORS.ring; f.fillRect(0, 0, W, H);
      o.drawImage(full, 0, 0);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      labels.push({ name: reg.name, bx: x0 - rad, by: y0 - rad, bw: x1 - x0 + rad * 2, bh: y1 - y0 + rad * 2 });
    }
    // nomes por cima de todos os contornos
    o.font = `600 ${font}px ${getComputedStyle(canvas).fontFamily || 'sans-serif'}`;
    o.textBaseline = 'middle';
    for (const lb of labels) drawLabel(o, lb, r, W, font);
    return { canvas: out, regions };
  }

  function drawLabel(ctx, { name, bx, by, bw, bh }, r, W, font) {
    // nome numa etiqueta escura: ao lado de formas finas (fitas empilhadas não se cobrem), acima das outras
    const text = name || '', tw = ctx.measureText(text).width, lh = font * 1.6, lw = tw + font * 1.2;
    let lx, ly;
    if (bh < lh * 1.8) {
      ly = by + bh / 2 - lh / 2;
      lx = bx + bw + 6 + lw <= W - 2 ? bx + bw + 6 : Math.max(2, bx - 6 - lw);
    } else {
      lx = Math.min(Math.max(bx, r.x), r.x + r.w - lw);
      ly = by - lh - 4 >= 2 ? by - lh - 4 : by + bh + 4;
    }
    roundRect(ctx, lx, ly, lw, lh, lh / 2);
    ctx.fillStyle = COLORS.label; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.stroke();
    ctx.fillStyle = '#F3F4F6'; ctx.fillText(text, lx + font * 0.6, ly + lh / 2);
  }

  function frame(now) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_MS - 2 || hidden()) return;
    last = now;
    const st = getState();
    // miniatura nova: recalcula a grade (64×40, barato) e só conta como mudança se as cores mudaram de fato
    let gridChanged = false;
    const f = st.on && st.frame?.small?.width > 0 && st.frame.viewV > 0 ? st.frame : null;
    if (f && (f !== gridFrame || f.viewV !== gridV)) {
      if (f !== gridFrame) prevGrid = null; // outra captura (religou): começa do zero
      gridFrame = f; gridV = f.viewV;
      gridChanged = fillGrid(f);
    }
    // só redesenha quando muda alguma coisa (cores, ligou/desligou, contornos, tamanho): tela parada = custo zero
    const key = `${st.on ? 1 : 0}|${f ? 1 : 0}|${st.showDevices ? 1 : 0}|${canvas.width}x${canvas.height}`;
    const regions = st.showDevices ? st.regions : null;
    if (!gridChanged && key === drawnKey && regions === drawnRegions) return;
    drawnKey = key; drawnRegions = regions;
    draw(st);
  }
  raf = requestAnimationFrame(frame);

  return {
    /** Força um redesenho no próximo quadro (ligou/desligou, trocou de modo, ajuste mudou). */
    refresh() { drawnKey = null; },
    /** Troca a densidade da grade de pontos ('low' | 'medium' | 'high' | 'max'): refaz grade, brilho e máscara. */
    setDensity(d) {
      const [c, r] = gridSize(d);
      if (c === COLS && r === ROWS) return;
      COLS = c; ROWS = r;
      grid = mk(COLS, ROWS); gctx = grid.getContext('2d', { willReadFrequently: true });
      glow = mk(COLS + GLOW_M * 2, ROWS + GLOW_M * 2); wctx = glow.getContext('2d');
      prevGrid = null; gridFrame = null; gridV = -1; outlines = null; // tudo que dependia do tamanho antigo
      rebuild(); drawnKey = null;
    },
    dispose() { disposed = true; cancelAnimationFrame(raf); ro.disconnect(); }
  };
}
