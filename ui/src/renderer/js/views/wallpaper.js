// Aba Papel de Parede: ajustes do papel de parede animado + a biblioteca de mídia do Alado (imagens, GIFs e
// vídeos copiados para dentro do app — ver src/main/library.js). Quem desenha o fundo é um processo à parte
// (src/wallpaper); aqui só se escolhe o arquivo e os ajustes. Só a prateleira 'wallpaper' da biblioteca aparece aqui:
// as imagens da tela do watercooler moram na aba Liquid Cooler (views/cooler.js).
import { h, switchEl, toast, icon as ico } from '../ui.js';
import { t } from '../i18n.js';
import { libraryPanel } from '../library.js';
import { transformEditor } from '../transformEditor.js';
import { fitToCover } from '../../../common/transform.mjs';

export function renderWallpaper(root) {
  let w = null, disposed = false;
  const settings = h('div');
  const libBody = h('div', { class: 'cooler-lib' });
  // prévia da área de trabalho com o ajuste (esticar, girar, mover): mexer aqui muda o papel de parede na hora
  // o "Ajuste à tela" saiu (a prévia faz o mesmo). Quem tinha Esticar/Inteira gravado ganha, na primeira vez
  // que a imagem carrega aqui, o ajuste equivalente sobre Preencher — o papel de parede continua igual.
  const editor = transformEditor({ aspect: screen.width / screen.height, onCommit: v => window.api.wallpaper.set({ transform: v }).then(x => { w = x; }),
    onCrop: () => panel.recrop(),
    onMediaSize: (mw, mh) => {
      if (!w || !w.fit || w.fit === 'cover') return;
      patch({ fit: 'cover', transform: fitToCover(w.fit, mw, mh, screen.width, screen.height, w.transform) });
    } });
  const previewBox = h('div', {}, h('div', { class: 'panel cooler-preview' }, h('h3', {}, t('wallpaper.preview')), editor.el));
  let current = null; // item da biblioteca que está (ou estava, se desligado) na área de trabalho
  // memória do papel de parede: o principal mede a cada 5 s, só enquanto esta aba está aberta
  const memEl = h('div', { class: 'wp-mem', 'aria-live': 'polite' });
  let mem = null;
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head compact' }, h('h1', {}, t('wallpaper.title')), h('div', { class: 'grow' }),
      h('button', { class: 'btn sm primary', onclick: () => panel.add() }, ico('plus'), t('library.addFiles'))),
    h('div', { class: 'page-sub', style: { padding: '0 28px 4px' } }, t('wallpaper.subtitle')),
    h('div', { class: 'page-body' }, settings, h('div', { class: 'cooler-grid wp-grid' }, previewBox, libBody)));
  root.append(page);

  async function patch(p) { w = await window.api.wallpaper.set(p); renderSettings(); }
  const panel = libraryPanel({
    scope: 'wallpaper', page, emptyText: t('wallpaper.emptyText'), useLabel: t('library.useWallpaper'),
    isActive: (lib, item) => lib.usage.wallpaper === item.id && lib.usage.wallpaperOn,
    crop: { aspect: () => screen.width / screen.height, current: () => w?.transform },
    use: async (item, transform) => {
      // já está na área de trabalho: só o ajuste muda, sem reiniciar o papel de parede
      if (transform && w?.enabled && w.fit === 'cover' && current?.id === item.id) { await patch({ transform }); return; }
      await patch({ item: item.id, enabled: true, ...(transform && { transform }) }); toast(t('wallpaper.applied')); panel.refresh();
    },
    moveTo: { scope: 'cooler', label: t('library.moveToCooler'), done: t('library.movedToCooler') },
    // o papel de parede em uso pode ter sido excluído: os ajustes mostram o estado novo
    onChange: lib => {
      current = lib.items.find(i => i.id === lib.usage.wallpaper) || null;
      renderPreview();
      if (w) window.api.wallpaper.get().then(x => { w = x; renderSettings(); });
    }
  });
  libBody.append(panel.el);

  function renderPreview() {
    if (disposed || !w) return;
    editor.setFit(w.fit || 'cover');
    editor.setValue(w.transform);
    editor.setMedia(current?.url || null, current?.kind === 'video');
  }

  function renderSettings() {
    if (disposed || !w) return;
    renderPreview();
    settings.replaceChildren(h('div', { class: 'panel wp-bar' },
      h('div', { class: 'param' }, h('label', {}, t('wallpaper.enabled')),
        switchEl(!!(w.enabled && w.file), v => {
          if (v && !w.file) { toast(t('wallpaper.pickFirst')); renderSettings(); return; }
          patch({ enabled: v }).then(panel.refresh);
        }, t('wallpaper.enabledLabel'))),
      h('div', { class: 'param' }, h('label', {}, t('wallpaper.pauseFullscreen')),
        switchEl(!!w.pauseFullscreen, v => patch({ pauseFullscreen: v }), t('wallpaper.pauseFullscreen'))),
      w.pauseFullscreen ? h('div', { class: 'param', title: t('wallpaper.pauseMaximizedHint') },
        h('label', {}, t('wallpaper.pauseMaximized')),
        switchEl(!!w.pauseMaximized, v => patch({ pauseMaximized: v }), t('wallpaper.pauseMaximized'))) : null,
      w.error ? h('div', { class: 'banner err', role: 'alert' }, ico('error'), h('span', { class: 'grow' }, w.error)) : null,
      memEl));
    renderMemory();
  }

  // "Usando ~140 MB de memória · tocando a cópia na resolução do monitor"; com ~300 MB ou mais, uma dica do que alivia
  const HEAVY_MB = 300;
  function renderMemory() {
    if (disposed) return;
    if (!mem || !mem.running) { memEl.replaceChildren(); memEl.hidden = true; return; }
    memEl.hidden = false;
    const line = [mem.mb == null ? t('wallpaper.memoryMeasuring') : t('wallpaper.memory', { mb: mem.mb })];
    if (mem.copy) line.push(t(`wallpaper.copy.${mem.copy}`));
    const tips = [];
    if (mem.mb >= HEAVY_MB) {
      if (mem.copy === 'making' || mem.copy === 'pending') tips.push(t('wallpaper.memoryTipCopy'));
      else if (mem.video && mem.copy !== 'in-use') tips.push(t('wallpaper.memoryTipVideo'));
      if (!mem.pauseFullscreen) tips.push(t('wallpaper.memoryTipPause', { label: t('wallpaper.pauseFullscreen') }));
      if (!tips.length && mem.video) tips.push(t('wallpaper.memoryTipStill')); // já está tudo no mais leve possível
    }
    memEl.replaceChildren(h('span', { class: 'dim' }, line.join(' · ')),
      ...(tips.length ? [h('span', { class: 'wp-mem-tip' }, [t('wallpaper.memoryTip'), ...tips].join(' '))] : []));
  }
  const offMem = window.api.wallpaper.onMemory(m => { mem = m; renderMemory(); });
  window.api.wallpaper.watchMemory(true);

  const off = window.api.wallpaper.onStatus(s => { if (w) { w = { ...w, ...s }; renderSettings(); } });
  window.api.wallpaper.get().then(x => { w = x; renderSettings(); });
  return () => { disposed = true; off(); offMem(); window.api.wallpaper.watchMemory(false); panel.dispose(); };
}
