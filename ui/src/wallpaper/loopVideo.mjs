// Vídeo em loop sem travada na virada. O `loop` do <video> volta ao início com uma busca (seek): o Chromium esvazia o
// decodificador e enche de novo, e nesse meio tempo a tela fica parada no último quadro (medido: 50 a 83 ms contra 33 ms
// de um quadro normal, com o quadro 0 pulado). Aqui um segundo <video> espera pausado no quadro 0, invisível, e assume no
// instante em que o último quadro termina. Ele só é carregado perto do fim, para não gastar memória a volta inteira.

const LEAD = 4;        // segundos antes do fim em que o reserva é carregado
const KEEP_UNDER = 12; // vídeo mais curto que isto: os dois ficam carregados (recarregar a cada volta custaria mais)
const VSYNC = 1000 / 60;

/** Já é hora de trocar? now: instante do requestAnimationFrame (o que muda nele aparece na tela um vsync depois; o meio
 *  vsync a mais é folga: sem ela, uma diferença de microssegundos atrasava a troca em um quadro de tela). */
export const isTurn = (now, endsAt) => now + VSYNC * 1.5 >= endsAt;

/**
 * Fim real da imagem. Com uma trilha de som mais comprida que a do vídeo, duration é a do som e o último quadro ficaria
 * parado até ela acabar. lasts: tempo do último quadro nas voltas que chegaram ao fim; só vale quando duas coincidem.
 */
export function videoEnd(duration, lasts, step) {
  const [a, b] = lasts.slice(-2);
  return b !== undefined && Math.abs(a - b) < 0.002 && duration - b > step * 3 ? b + step : duration;
}

/**
 * { els, play(), pause(), destroy() }. els[0] começa visível; quem chama põe os dois na página, um sobre o outro, e aplica
 * o mesmo estilo em ambos. Usado pelo papel de parede e pela prévia da biblioteca (src/renderer/js/library.js).
 */
export function loopVideo(src) {
  const make = () => Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' });
  let cur = make(), next = make();
  const els = [cur, next];
  next.style.opacity = '0';
  let paused = false, loaded = false, raf = 0, cleanTimer = null;
  let last = 0, step = 1 / 30, lasts = [], end = Infinity;

  const start = v => v.play().catch(() => {});
  const load = () => { if (loaded) return; loaded = true; next.src = src; };
  const ready = () => loaded && !next.error && !next.seeking && next.readyState >= 2;

  function watch(v) {
    v.requestVideoFrameCallback((_, m) => {
      if (v !== cur) return;
      if (m.mediaTime > last && m.mediaTime - last < 0.2) step = m.mediaTime - last;
      last = m.mediaTime;
      end = videoEnd(v.duration, lasts, step);
      const left = end - last;
      if (left < LEAD) load();
      cancelAnimationFrame(raf);
      if (left < 0.25 && !paused) waitTurn(m.expectedDisplayTime + left * 1000);
      watch(v);
    });
  }
  function waitTurn(endsAt) {
    raf = requestAnimationFrame(now => { if (paused) return; if (isTurn(now, endsAt)) turn(); else waitTurn(endsAt); });
  }

  function turn() {
    cancelAnimationFrame(raf);
    last = 0;
    // o reserva não ficou pronto (disco lento, arquivo com defeito): volta ao início do jeito comum
    if (!ready()) { cur.currentTime = 0; return start(cur); }
    const old = cur;
    cur = next; next = old;
    cur.style.opacity = ''; old.style.opacity = '0';
    start(cur);
    watch(cur);
    // só mexe no antigo depois que a troca chegou à tela: descarregar antes mostraria um quadro preto
    clearTimeout(cleanTimer);
    const keep = old.duration < KEEP_UNDER;
    cleanTimer = setTimeout(() => {
      if (old !== next) return;
      old.pause();
      if (keep) old.currentTime = 0;
      else { loaded = false; old.removeAttribute('src'); old.load(); }
    }, Math.min(500, old.duration * 250));
  }

  for (const v of els) v.addEventListener('ended', () => {
    if (v !== cur) return;
    lasts = [...lasts.slice(-1), last];
    turn();
  });
  cur.src = src;
  watch(cur);
  start(cur);

  return {
    els,
    play() { paused = false; start(cur); },
    pause() { paused = true; cancelAnimationFrame(raf); cur.pause(); },
    /** Para de vez e solta o arquivo. */
    destroy() {
      paused = true; cur = null;
      cancelAnimationFrame(raf); clearTimeout(cleanTimer);
      for (const v of els) { v.pause(); v.removeAttribute('src'); v.load(); }
    }
  };
}
