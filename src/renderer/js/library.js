// Partes da biblioteca de mídia usadas por mais de uma tela (Papel de Parede e Watercooler):
// miniaturas paradas, tamanho em texto, importação e exclusão com aviso de uso.
import { h, toast, confirmDialog, prompt, moreButton, searchBox, requiredName, emptyState, icon as ico } from './ui.js';
import { t, fmtNumber } from './i18n.js';

/** "230 MB", "1,2 GB" no formato do idioma. */
function fmtBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n || 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${fmtNumber(v, { maximumFractionDigits: v < 10 && i ? 1 : 0 })} ${units[i]}`;
}

// Miniatura PNG parada, gerada uma vez pelo processo principal (miniaturas do próprio Windows: vídeo, GIF e imagem)
// e guardada pela biblioteca: a grade não fica tocando GIFs e vídeos (isso gastava CPU com a aba aberta).
let thumbQueue = Promise.resolve();
/** URL da miniatura (gera e guarda se ainda não existe). Uma por vez. */
function thumbFor(item) {
  if (item.thumb) return Promise.resolve(item.thumb);
  const job = thumbQueue.then(() => window.api.library.thumb(item.id));
  thumbQueue = job.catch(() => null);
  return job.then(url => { if (url) item.thumb = url; return url; });
}

/** Resumo de uma importação, em um aviso. */
function importToast(r) {
  const parts = [];
  if (r.added.length) parts.push(t('library.added', { n: r.added.length }));
  if (r.duplicates.length) parts.push(t('library.duplicates', { n: r.duplicates.length }));
  if (r.skipped.length) parts.push(t('library.skipped', { n: r.skipped.length }));
  if (parts.length) toast(parts.join(' · '), r.skipped.length && !r.added.length ? 'err' : '');
}

/** Exclui um item, avisando antes; se estiver em uso, explica o que vai desligar. Devolve a resposta da biblioteca ou null. */
export async function removeItem(item, scope) {
  if (!await confirmDialog(t('library.removeTitle'), t('library.removeText', { name: item.name }), t('common.delete'), true)) return null;
  let r = await window.api.library.remove(item.id, false, scope);
  if (!r.ok && r.inUse) {
    const where = r.inUse.map(u => t(`library.usedBy.${u}`)).join(t('library.and'));
    if (!await confirmDialog(t('library.inUseTitle'), t('library.inUseText', { where }), t('library.removeAnyway'), true)) return null;
    r = await window.api.library.remove(item.id, true, scope);
  }
  if (!r.ok) { toast(r.error || t('library.removeFailed'), 'err'); return null; }
  toast(t('library.removed'));
  return r;
}

/** Aceita arquivos arrastados do Explorer para `el`; onImported recebe a resposta da biblioteca. */
function dropZone(el, onImported, scope) {
  let depth = 0;
  el.addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { depth++; el.classList.add('dropping'); } });
  el.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; el.classList.remove('dropping'); } });
  el.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  el.addEventListener('drop', async e => {
    e.preventDefault(); depth = 0; el.classList.remove('dropping');
    const paths = [...(e.dataTransfer?.files || [])].map(f => window.api.library.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    toast(t('library.importing'));
    const r = await window.api.library.importPaths(paths, scope);
    importToast(r);
    onImported(r);
  });
}

/** Cartão de um item: miniatura, nome, tipo/tamanho, selos de uso e o menu de ações. */
function mediaCard(item, { usage, onClick, menu, active }) {
  const thumb = h('div', { class: 'lib-thumb wp-thumb' });
  const setImg = url => { if (url) Object.assign(thumb.style, { backgroundImage: `url("${url}")`, backgroundSize: 'cover', backgroundPosition: 'center' }); };
  setImg(item.thumb);
  if (!item.thumb) thumbFor(item).then(setImg);
  const badges = [];
  if (usage?.wallpaper === item.id && usage.wallpaperOn) badges.push(h('span', { class: 'chip ok live' }, t('library.badgeWallpaper')));
  if (usage?.cooler === item.id && usage.coolerOn) badges.push(h('span', { class: 'chip ok live' }, t('library.badgeCooler')));
  if (badges.length) thumb.append(h('div', { class: 'state', style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, badges));
  if (item.kind === 'video') thumb.append(h('span', { class: 'lib-kind', 'aria-hidden': 'true' }, ico('play', 'fill')));
  if (menu) thumb.append(h('div', { class: 'thumb-tools' }, menu));
  const card = h('div', { class: `card lib-card clickable ${active ? 'active' : ''}`, role: 'button', tabindex: '0', 'aria-label': item.name,
    onclick: onClick, onkeydown: e => { if (e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick?.(); } } },
    thumb,
    h('div', { class: 'lib-body' }, h('div', { class: 'lib-title' }, item.name),
      h('div', { class: 'lib-desc' }, `${t(`library.kind.${item.kind}`)} · ${fmtBytes(item.size)}`)));
  return card;
}

// filtros: "Animadas" junta GIFs/WebP animados e vídeos (antes os vídeos tinham um filtro só deles)
// 26.12.11: sem o "Tudo" — só Animadas e Imagens
const FILTERS = ['animated', 'image'];
const inFilter = (item, f) => f === 'all' || (f === 'animated' ? item.kind === 'animated' || item.kind === 'video' : item.kind === f);

/**
 * A biblioteca de uma prateleira (Papel de Parede ou Watercooler): filtros por tipo, busca, espaço ocupado, a grade
 * e o menu de cada item. A tela diz o que está "em uso", como usar, para onde mover e o texto de vazio.
 *   scope        'wallpaper' | 'cooler'
 *   page         elemento que aceita arquivos arrastados
 *   isActive(lib, item), use(item) → promessa, useLabel, emptyText
 *   moveTo       { scope, label, done } (o item só oferece se a outra prateleira o aceita)
 *   onChange(lib) depois de cada carga (a tela pode redesenhar o que depende da lista)
 * Devolve { el, add, refresh, dispose }.
 */
export function libraryPanel({ scope, page, isActive, use, useLabel, emptyText, moveTo, onChange }) {
  let lib = null, filter = 'animated', picked = false, q = '', disposed = false;
  let starter = []; // 26.12.10: mídia que vem com o app e ainda não foi instalada (como os efeitos do Descobrir)
  let starterRemoved = 0; // 26.12.14: quantos a pessoa excluiu do app nesta prateleira (para "Restaurar")
  const installing = new Set();
  const el = h('div');
  const loadStarter = () => window.api.library.starter(scope).then(s => { starter = s?.items || []; starterRemoved = s?.removed || 0; render(); }).catch(() => {});
  const show = r => { lib = r; render(); onChange?.(lib); loadStarter(); };
  const add = async () => { const r = await window.api.library.import(scope); importToast(r); show(r); };
  const refresh = async () => show(await window.api.library.list(scope));
  dropZone(page, show, scope);

  function render() {
    if (disposed || !lib) return;
    const filters = FILTERS;
    const counts = Object.fromEntries(filters.map(f => [f, lib.items.filter(i => inFilter(i, f)).length]));
    // sem escolha da pessoa ainda: abre em Imagens se só houver imagens (na biblioteca ou para instalar)
    if (!picked) {
      const has = f => counts[f] || starter.some(i => inFilter(i, f));
      filter = !has('animated') && has('image') ? 'image' : 'animated';
    }
    const grid = h('div', { class: 'lib-grid' });
    const starterBox = h('div', { class: 'starter' });
    el.replaceChildren(h('div', { class: 'toolbar compact', style: { alignItems: 'center' } },
      h('h3', { style: { margin: 0 } }, t('library.title')),
      h('div', { class: 'tabs' }, filters.map(f => h('button', { class: `tab ${filter === f ? 'active' : ''}`, 'aria-pressed': String(filter === f),
        onclick: () => { filter = f; picked = true; render(); } }, t(`library.filter.${f}`), h('span', { class: 'n' }, counts[f])))),
      searchBox(q, t('library.search'), v => { q = v; drawGrid(); }),
      h('span', { class: 'grow' }),
      h('span', { class: 'dim', title: t('library.storageHint') }, t('library.storage', { n: lib.items.length, size: fmtBytes(lib.totalBytes) })),
      moreButton(() => [{ label: t('library.openFolder'), action: () => window.api.library.openFolder() },
        starterRemoved ? { label: t('library.restoreRemoved', { n: starterRemoved }), action: async () => {
          const n = await window.api.library.restoreStarter(scope);
          toast(t('library.restored', { n })); loadStarter();
        } } : null], { cls: 'btn icon ghost', alignRight: true })), grid, starterBox);

    // "Para instalar": a mídia que vem com o app fica fora da biblioteca até a pessoa pedir (não ocupa espaço à toa)
    function drawStarter() {
      const ql = q.trim().toLowerCase();
      const list = starter.filter(i => inFilter(i, filter) && (!ql || i.name.toLowerCase().includes(ql)));
      if (!list.length) { starterBox.replaceChildren(); return; }
      starterBox.replaceChildren(h('h3', { class: 'starter-title' }, t('library.starterTitle')),
        h('div', { class: 'lib-grid' }, list.map(item => {
          const busy = installing.has(item.key);
          const install = async () => {
            if (installing.has(item.key)) return;
            installing.add(item.key); drawStarter();
            try {
              const r = await window.api.library.installStarter(item.key, scope);
              if (r.ok) toast(t('library.starterInstalled', { name: item.name })); else toast(t('discover.installFailed'), 'err');
              installing.delete(item.key);
              show(r);
            } catch (e) { installing.delete(item.key); toast(t('discover.installFailed'), 'err'); drawStarter(); }
          };
          // 26.12.14 ⋯: instalar ou excluir do app (a mídia some de "Para instalar" e o arquivo que veio com o app é apagado)
          const removeIt = async () => {
            if (!await confirmDialog(t('library.starterRemove'), t('library.starterRemoveText', { name: item.name }), t('common.delete'), true)) return;
            if (await window.api.library.removeStarter(item.key, scope)) { toast(t('library.starterRemoved', { name: item.name })); loadStarter(); }
          };
          const thumb = h('div', { class: 'lib-thumb wp-thumb' },
            h('div', { class: 'thumb-tools', onclick: ev => ev.stopPropagation(), onkeydown: ev => ev.stopPropagation() }, moreButton(() => [
              { label: t('discover.install'), disabled: busy, action: install }, '-',
              { label: t('library.starterRemove'), disabled: busy, action: removeIt }], { cls: 'star more' })));
          if (item.thumb) Object.assign(thumb.style, { backgroundImage: `url("${item.thumb}")`, backgroundSize: 'cover', backgroundPosition: 'center' });
          if (item.kind === 'video') thumb.append(h('span', { class: 'lib-kind', 'aria-hidden': 'true' }, ico('play', 'fill')));
          return h('div', { class: 'card lib-card not-installed clickable', role: 'button', tabindex: '0', 'aria-label': `${t('discover.install')}: ${item.name}`,
            onclick: install, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); install(); } } },
            thumb,
            h('div', { class: 'lib-body' },
              h('div', { class: 'lib-title-row' }, h('div', { class: 'lib-title grow' }, item.name),
                h('button', { class: 'btn sm primary', disabled: busy, onclick: e => { e.stopPropagation(); install(); } }, ico('download'), busy ? t('library.starterInstalling') : t('discover.install'))),
              h('div', { class: 'lib-desc' }, `${t(`library.kind.${item.kind}`)} · ${fmtBytes(item.size)}`)));
        })));
    }

    function drawGrid() {
      drawStarter();
      if (!lib.items.length && starter.length) { grid.replaceChildren(); return; } // só há o que instalar: a lista abaixo basta
      if (!lib.items.length) {
        grid.replaceChildren(emptyState(t('library.emptyTitle'), emptyText, h('button', { class: 'btn primary', onclick: add }, ico('plus'), t('common.add'))));
        return;
      }
      const ql = q.trim().toLowerCase();
      // a biblioteca já vem com os usados por último primeiro; o que está em uso agora fica sempre no topo
      // (inclusive o escolhido antes de a lista guardar quando cada item foi usado)
      const items = lib.items.filter(i => inFilter(i, filter) && (!ql || i.name.toLowerCase().includes(ql)))
        .map((item, n) => ({ item, n, on: isActive(lib, item) })).sort((a, b) => (b.on - a.on) || (a.n - b.n)).map(x => x.item);
      if (!items.length) { grid.replaceChildren(emptyState(null, t('library.nothingFound'))); return; }
      grid.replaceChildren(...items.map(item => {
        const active = isActive(lib, item);
        const apply = async () => { if (!active) await use(item); };
        return mediaCard(item, {
          usage: lib.usage, active, onClick: apply,
          menu: moreButton(() => [
            { label: useLabel, disabled: active, action: apply },
            item.canGoTo?.includes(moveTo.scope) ? { label: moveTo.label, disabled: active, action: async () => { lib = await window.api.library.move(item.id, scope, moveTo.scope); toast(moveTo.done); render(); } } : null,
            { label: t('library.rename'), action: async () => { const n = await prompt(t('library.renameTitle'), { value: item.name, validate: requiredName }); if (n) show(await window.api.library.rename(item.id, n, scope)); } },
            '-',
            { label: t('library.removeMenu'), action: async () => { const r = await removeItem(item, scope); if (r) show(r); } }
          ], { cls: 'star more' })
        });
      }));
    }
    drawGrid();
  }

  const offLib = window.api.library.onChanged(refresh); // entrou mídia que vem com o app
  refresh();
  return { el, add, refresh, dispose: () => { disposed = true; offLib(); } };
}
