// "Escolher recorte": a imagem inteira aparece, com a moldura da tela por cima; o que fica fora da moldura escurece.
// A pessoa arrasta e aproxima a imagem até a moldura mostrar o pedaço que ela quer (como a foto de perfil do Discord).
// O resultado é o mesmo ajuste { sx, sy, rot, x, y } da prévia (src/common/transform.mjs): nada é cortado no arquivo.
import { h, modal, slider, icon as ico } from './ui.js';
import { t } from './i18n.js';
import { firstFrame } from './transformEditor.js';
import { DEFAULT_TRANSFORM, MIN_S, MAX_S, cleanTransform, transformCss, fitScale, clampPan } from '../../common/transform.mjs';

/**
 * opts: { url, isVideo, aspect (largura/altura da tela), value (ajuste de partida; vazio = preencher, no centro) }
 * Resolve com o ajuste escolhido, ou null se a pessoa cancelou.
 */
export function cropDialog({ url, isVideo, aspect = 1, value }) {
  let cur = cleanTransform(value), mw = 0, mh = 0;
  const media = isVideo ? firstFrame(url) : h('img', { src: url, alt: t('transform.chosenImage'), class: 'te-media', draggable: false });
  media.style.objectFit = 'cover';
  const frame = h('div', { class: 'crop-frame' }, media);
  // a moldura ocupa até 70% do palco (16:10), para sobrar lugar em volta para o resto da imagem
  Object.assign(frame.style, { aspectRatio: String(aspect) }, aspect >= 1.6 ? { width: '70%' } : { height: '70%' });
  const stage = h('div', { class: 'crop-stage', tabindex: '0', 'aria-label': t('transform.cropHelp') }, frame);

  const zoom = slider({ min: MIN_S * 100, max: MAX_S * 100, value: 100, suffix: '%', onInput: v => scaleBy(v / 100 / cur.sx) });
  function live(p) {
    cur = cleanTransform({ ...cur, ...p });
    if (mw && mh) cur = clampPan(cur, mw, mh, aspect, 1);
    media.style.transform = transformCss(cur);
    zoom.setValue(Math.round(cur.sx * 100));
  }
  /** Aproxima ou afasta em torno do centro da moldura, mantendo o esticado. */
  function scaleBy(k) {
    k = Math.min(k, MAX_S / Math.max(cur.sx, cur.sy));
    k = Math.max(k, MIN_S / Math.min(cur.sx, cur.sy));
    live({ sx: cur.sx * k, sy: cur.sy * k, x: cur.x * k, y: cur.y * k });
  }
  /** Volta ao centro, preenchendo a moldura (whole: com a imagem inteira dentro dela), no giro dado. */
  function fitTo(whole, rot = cur.rot) {
    const s = mw && mh ? fitScale(mw, mh, aspect, 1, rot, whole) : 1;
    live({ ...DEFAULT_TRANSFORM, rot, sx: s, sy: s });
  }
  media.addEventListener('load', () => {
    mw = isVideo ? media.width : media.naturalWidth; mh = isVideo ? media.height : media.naturalHeight;
    live({});
  }, { once: true });

  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const r = frame.getBoundingClientRect(), start = { ...cur }, px = e.clientX, py = e.clientY;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('dragging');
    const move = ev => live({ x: start.x + (ev.clientX - px) / r.width, y: start.y + (ev.clientY - py) / r.height });
    const up = () => {
      stage.classList.remove('dragging');
      stage.removeEventListener('pointermove', move);
      for (const n of ['pointerup', 'pointercancel']) stage.removeEventListener(n, up);
    };
    stage.addEventListener('pointermove', move);
    for (const n of ['pointerup', 'pointercancel']) stage.addEventListener(n, up);
  });
  stage.addEventListener('wheel', e => { e.preventDefault(); scaleBy(Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  stage.addEventListener('keydown', e => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const keys = { ArrowLeft: () => live({ x: cur.x - step }), ArrowRight: () => live({ x: cur.x + step }),
      ArrowUp: () => live({ y: cur.y - step }), ArrowDown: () => live({ y: cur.y + step }),
      '+': () => scaleBy(1.05), '=': () => scaleBy(1.05), '-': () => scaleBy(1 / 1.05) };
    if (!keys[e.key]) return;
    e.preventDefault(); keys[e.key]();
  });

  live({});
  const body = h('div', { class: 'crop' },
    stage,
    h('div', { class: 'dim te-hint' }, t('transform.cropHelp')),
    h('div', { class: 'param' }, h('label', {}, t('transform.cropZoom')), zoom),
    h('div', { class: 'te-buttons' },
      h('button', { class: 'btn sm', title: t('transform.cropFillHint'), onclick: () => fitTo(false) }, t('transform.cropFill')),
      h('button', { class: 'btn sm', title: t('transform.cropWholeHint'), onclick: () => fitTo(true) }, t('transform.cropWhole')),
      h('button', { class: 'btn sm', title: t('transform.rotate90Hint'), onclick: () => fitTo(false, Math.round(cur.rot / 90) * 90 + 90) }, ico('refresh'), t('transform.rotate90'))));
  return modal(t('transform.cropTitle'), body, [
    { label: t('common.cancel'), value: () => null },
    { label: t('transform.cropApply'), primary: true, value: () => ({ ...cur }) }
  ]);
}
