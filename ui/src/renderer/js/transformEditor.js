// Prévia que ajusta a imagem do jeito que a pessoa quer: esticar (largura e altura separadas), girar em qualquer
// ângulo, aumentar/diminuir e arrastar para o lado. Usada pela aba Papel de Parede e pela aba Liquid Cooler.
// O ajuste é { sx, sy, rot, x, y } (regra em src/common/transform.mjs). Ele vale por cima do ajuste à tela, girando e
// esticando em torno do centro — a mesma conta que o papel de parede (src/wallpaper/wallpaper.js, CSS) e a tela do
// cooler (coolerStream.js, canvas) fazem, então a prévia é o que vai aparecer.
//   Na prévia: arrastar move · roda do mouse aumenta/diminui · alças nas bordas esticam · a bolinha de cima gira
//   (encaixa em 0°, 45°, 90°… ao passar perto; com Shift, gira livre).
import { h, slider, icon as ico } from './ui.js';
import { t } from './i18n.js';
import { DEFAULT_TRANSFORM, MIN_S, MAX_S, cleanTransform, transformCss } from '../../common/transform.mjs';

/**
 * Primeiro quadro de um vídeo num canvas (avisa com 'load' ou 'error', como uma imagem). O vídeo é solto logo depois:
 * parado na prévia, um 4K segurava ~350 MB na memória.
 */
export function firstFrame(src) {
  const canvas = h('canvas', { class: 'te-media' });
  const video = h('video', { muted: true, preload: 'auto', playsInline: true });
  const done = type => {
    video.onloadeddata = video.onerror = null;
    video.removeAttribute('src'); video.load();
    canvas.dispatchEvent(new Event(type));
  };
  video.onloadeddata = () => {
    const k = Math.min(1, 1280 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * k); canvas.height = Math.round(video.videoHeight * k);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    done('load');
  };
  video.onerror = () => done('error');
  video.src = src;
  return canvas;
}

/**
 * opts: { aspect (largura/altura da tela), round (tela redonda do cooler), fit, value, filter,
 *         onCommit(ajuste) — chamado ao soltar o mouse / terminar de mexer (é quando grava),
 *         top — controles extras acima de "Esticar largura" (o Brilho da tela do cooler),
 *         onCrop() — botão "Escolher recorte" (cropDialog.js), só com imagem escolhida,
 *         onMediaSize(largura, altura) — tamanho real da mídia, quando ela carrega (conversão do antigo ajuste à tela) }
 * Devolve { el, setMedia(url, isVideo), setFit(fit), setValue(ajuste), setFilter(css), setAspect(a) }.
 */
export function transformEditor({ aspect = 16 / 9, round: roundScreen = false, fit = 'cover', value, filter = '', onCommit, top = null, onMediaSize, onCrop }) {
  let cur = cleanTransform(value), media = null, url = null;
  const empty = h('span', { class: 'dim te-empty' }, t('transform.noImage'));
  const clip = h('div', { class: 'te-clip' }, empty);
  const knob = h('div', { class: 'te-knob', title: t('transform.rotateKnob'), role: 'presentation' }, ico('refresh'));
  const edge = side => h('div', { class: `te-edge te-${side}`, title: t(side === 'l' || side === 'r' ? 'transform.stretchEdgeX' : 'transform.stretchEdgeY'), 'data-side': side });
  const stage = h('div', { class: `te-stage ${roundScreen ? 'round' : ''}`, tabindex: '0', 'aria-label': t('transform.stageLabel') },
    clip, edge('l'), edge('r'), edge('t'), edge('b'), knob);
  const box = h('div', { class: 'te-wrap' }, stage, h('div', { class: 'dim te-hint' }, t('transform.stageHint')));

  const sx = slider({ min: 20, max: 400, value: Math.round(cur.sx * 100), suffix: '%', onInput: v => live({ sx: v / 100 }), onChange: () => commit() });
  const sy = slider({ min: 20, max: 400, value: Math.round(cur.sy * 100), suffix: '%', onInput: v => live({ sy: v / 100 }), onChange: () => commit() });
  const rot = slider({ min: -180, max: 180, value: Math.round(cur.rot), suffix: '°', onInput: v => live({ rot: v }), onChange: () => commit() });
  const row = (label, ctl, hint) => h('div', { class: 'param', title: hint }, h('label', {}, label), ctl);
  const cropBtn = onCrop && h('button', { class: 'btn sm primary', title: t('transform.cropHint'), onclick: () => onCrop() }, t('transform.crop'));
  const controls = h('div', { class: 'te-controls' },
    top,
    row(t('transform.stretchX'), sx, t('transform.stretchXHint')),
    row(t('transform.stretchY'), sy, t('transform.stretchYHint')),
    row(t('transform.rotate'), rot, t('transform.rotateHint')),
    h('div', { class: 'te-buttons' },
      cropBtn,
      h('button', { class: 'btn sm', title: t('transform.rotate90Hint'), onclick: () => { live({ rot: Math.round(cur.rot / 90) * 90 + 90 }); commit(); } }, ico('refresh'), t('transform.rotate90')),
      h('button', { class: 'btn sm', title: t('transform.centerHint'), onclick: () => { live({ x: 0, y: 0 }); commit(); } }, t('transform.center')),
      h('button', { class: 'btn sm', title: t('transform.resetHint'), onclick: () => { live({ ...DEFAULT_TRANSFORM }); commit(); } }, ico('undo'), t('transform.reset'))));
  const el = h('div', { class: 'te' }, box, controls);

  function apply() {
    if (media) media.style.transform = transformCss(cur);
    sx.setValue(Math.round(cur.sx * 100)); sy.setValue(Math.round(cur.sy * 100)); rot.setValue(Math.round(cur.rot));
  }
  function live(p) { cur = cleanTransform({ ...cur, ...p }); apply(); }
  let saved = JSON.stringify(cur);
  function commit() { const s = JSON.stringify(cur); if (s === saved) return; saved = s; onCommit?.({ ...cur }); }

  // arrastar: mover (na imagem), esticar (bordas) ou girar (bolinha)
  stage.addEventListener('pointerdown', e => {
    if (!media || e.button !== 0) return;
    const r = stage.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const start = { ...cur }, px = e.clientX, py = e.clientY;
    const side = e.target.closest('.te-edge')?.dataset.side;
    const mode = e.target.closest('.te-knob') ? 'rot' : side ? 'edge' : 'move';
    const a0 = Math.atan2(py - cy, px - cx);
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('dragging');
    e.preventDefault();
    const move = ev => {
      const dx = ev.clientX - px, dy = ev.clientY - py;
      if (mode === 'move') live({ x: start.x + dx / r.width, y: start.y + dy / r.height });
      else if (mode === 'edge') {
        // a borda puxada anda junto com o mouse: esticar dos dois lados = o dobro do arraste
        if (side === 'l' || side === 'r') live({ sx: start.sx * (1 + 2 * (side === 'r' ? dx : -dx) / r.width) });
        else live({ sy: start.sy * (1 + 2 * (side === 'b' ? dy : -dy) / r.height) });
      } else {
        let a = start.rot + (Math.atan2(ev.clientY - cy, ev.clientX - cx) - a0) * 180 / Math.PI;
        if (!ev.shiftKey) { const snap = Math.round(a / 45) * 45; if (Math.abs(a - snap) < 4) a = snap; }
        live({ rot: a });
      }
    };
    const up = () => {
      stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); stage.removeEventListener('pointercancel', up);
      stage.classList.remove('dragging');
      commit();
    };
    stage.addEventListener('pointermove', move); stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  });
  // roda do mouse: aumenta/diminui mantendo a proporção do esticado; grava quando a roda para
  let wheelTimer = null;
  stage.addEventListener('wheel', e => {
    if (!media) return;
    e.preventDefault();
    const k = Math.exp(-e.deltaY * 0.0015);
    if (cur.sx * k < MIN_S || cur.sy * k < MIN_S || cur.sx * k > MAX_S || cur.sy * k > MAX_S) return;
    live({ sx: cur.sx * k, sy: cur.sy * k });
    clearTimeout(wheelTimer); wheelTimer = setTimeout(commit, 350);
  }, { passive: false });
  // teclado: setas movem, + e - aumentam/diminuem, [ e ] giram
  stage.addEventListener('keydown', e => {
    if (!media) return;
    const step = e.shiftKey ? 0.05 : 0.01;
    const keys = { ArrowLeft: { x: cur.x - step }, ArrowRight: { x: cur.x + step }, ArrowUp: { y: cur.y - step }, ArrowDown: { y: cur.y + step },
      '+': { sx: cur.sx * 1.05, sy: cur.sy * 1.05 }, '=': { sx: cur.sx * 1.05, sy: cur.sy * 1.05 }, '-': { sx: cur.sx / 1.05, sy: cur.sy / 1.05 },
      '[': { rot: cur.rot - (e.shiftKey ? 15 : 1) }, ']': { rot: cur.rot + (e.shiftKey ? 15 : 1) } };
    if (!keys[e.key]) return;
    e.preventDefault(); live(keys[e.key]); commit();
  });

  let curFit = fit;
  function setMedia(u, isVideo) {
    if (u === url && media) return;
    url = u;
    if (cropBtn) cropBtn.disabled = !u;
    if (!u) { media = null; clip.replaceChildren(empty); stage.classList.add('empty'); return; }
    media = isVideo ? firstFrame(u)
      : h('img', { src: u, alt: t('transform.chosenImage'), class: 'te-media', draggable: false });
    media.style.objectFit = curFit;
    if (onMediaSize) {
      const m = media;
      m.addEventListener('load', () => {
        const w = isVideo ? m.width : m.naturalWidth, hh = isVideo ? m.height : m.naturalHeight; // só a proporção importa
        if (media === m && w && hh) onMediaSize(w, hh);
      }, { once: true });
    }
    // a imagem anterior fica até a nova ter o primeiro quadro (antes a prévia piscava vazia na troca)
    const next = media, old = [...clip.children].filter(c => c !== empty);
    const swap = () => { if (media === next) { old.forEach(o => o.remove()); empty.remove(); } };
    if (old.length) { clip.append(next); next.addEventListener('load', swap, { once: true }); next.addEventListener('error', swap, { once: true }); }
    else clip.replaceChildren(next);
    stage.classList.remove('empty');
    apply();
  }
  const setAspect = a => { stage.style.aspectRatio = String(a > 0 ? a : 16 / 9); };
  setAspect(aspect);
  clip.style.filter = filter;
  setMedia(null);
  return {
    el, setMedia, setAspect,
    setFit: f => { curFit = f; if (media) media.style.objectFit = f; },
    setFilter: f => { clip.style.filter = f; },
    setValue: v => { cur = cleanTransform(v); saved = JSON.stringify(cur); apply(); }
  };
}
