// Aba Liquid Cooler: imagem (parada ou animada) na tela do cooler. Quem manda os quadros é coolerStream.js
// (funciona com a aba fechada); o driver fica no processo principal (src/main/coolerLcd.js).
// Layout (2.1), como a aba Papel de Parede: barra de ajustes no topo (com o estado da conexão numa pílula pequena —
// o texto completo aparece ao passar o mouse), a prévia da tela e a biblioteca própria do cooler (prateleira 'cooler').
import { app, on } from '../state.js';
import { h, slider, switchEl, toast, icon as ico } from '../ui.js';
import { t, has } from '../i18n.js';
import { libraryPanel } from '../library.js';
import { setCooler } from '../coolerStream.js';
import { transformEditor } from '../transformEditor.js';
import { fitToCover } from '../../../common/transform.mjs';

// estados vindos de cooler:status (src/main/main.js): título em cooler.state.<estado>, texto em cooler.text.<estado>;
// os de falha trazem o detalhe em status.error (já no idioma escolhido)
const stateText = s => (has(`cooler.state.${s}`) ? s : 'missing');

/** Linhas de informação da tela conectada (modelo, porta, firmware). */
function deviceLines(d) {
  if (!d) return [];
  const kind = d.kind === 'hid' ? 'USB HID' : d.kind === 'serial' ? t('cooler.serial') : 'USB';
  return [
    d.name && t(d.untested ? 'cooler.modelUntested' : 'cooler.model', { name: d.name }),
    d.port && t('cooler.connection', { kind, port: d.port }),
    d.firmware && t('cooler.firmware', { firmware: d.firmware, hardware: d.hardware || '?', app: d.app || '?' }),
    d.width && t('cooler.resolution', { w: d.width, h: d.height })
  ].filter(Boolean);
}

export function renderCooler(root) {
  let disposed = false, status = { state: 'checking' }, imageUrl = null;
  const c = () => app.store.cooler;
  const bar = h('div');
  const previewBox = h('div');
  const libBody = h('div', { class: 'cooler-lib' });
  const page = h('div', { class: 'page' },
    h('div', { class: 'page-head compact' }, h('h1', {}, t('cooler.title')), h('div', { class: 'grow' }),
      h('button', { class: 'btn sm primary', title: t('cooler.addHint'), onclick: () => panel.add() }, ico('plus'), t('library.addFiles'))),
    h('div', { class: 'page-sub', style: { padding: '0 28px 4px' } }, t('cooler.subtitle')),
    h('div', { class: 'page-body' }, bar, h('div', { class: 'cooler-grid' }, previewBox, libBody)));
  root.append(page);
  const panel = libraryPanel({
    scope: 'cooler', page, emptyText: t('cooler.emptyText'), useLabel: t('library.useCooler'),
    isActive: (lib, item) => lib.usage.cooler === item.id,
    crop: { aspect: () => { const [W, H] = screenAspect(); return W / H; }, current: () => c().transform },
    use: async (item, transform) => { await save({ item: item.id, ...(transform && { transform }) }); toast(t('library.coolerSet')); }, // o evento 'cooler' recarrega a lista
    moveTo: { scope: 'wallpaper', label: t('library.moveToWallpaper'), done: t('library.movedToWallpaper') },
    // prévia: a imagem em uso pelo endereço que a biblioteca já dá (sem montar file:// aqui)
    onChange: lib => { const url = lib.items.find(i => i.id === lib.usage.cooler)?.url || null; if (url !== imageUrl) { imageUrl = url; renderPreview(); } }
  });
  libBody.append(panel.el);

  async function check() {
    status = { state: 'checking' }; renderBar();
    status = await window.api.cooler.status().catch(e => ({ state: 'open', error: e.message }));
    renderBar(); renderPreview();
  }
  async function save(p) {
    await setCooler(p); // a tela redesenha pelo evento 'cooler'
    if ('enabled' in p) check(); // ligar/desligar muda o estado da conexão
  }

  /** Pílula pequena com o estado da conexão; o texto inteiro (e o modelo, porta, firmware) vem no tooltip. */
  function connPill() {
    const s = stateText(status.state);
    const tone = status.state === 'connected' ? 'ok' : ['checking', 'disabled', 'idle'].includes(status.state) ? 'off' : 'err';
    const tip = [t('cooler.connectionTitle'), has(`cooler.text.${s}`) ? t(`cooler.text.${s}`) : '',
      status.error ? t('cooler.detail', { error: status.error }) : '', ...deviceLines(status.device),
      status.state === 'checking' ? '' : t('cooler.clickToCheck')].filter(Boolean).join('\n');
    return h('button', { class: `chip cooler-conn ${tone}`, title: tip, 'aria-label': `${t('cooler.connectionTitle')}: ${t(`cooler.state.${s}`)}`,
      disabled: status.state === 'checking', onclick: check },
      ico(status.state === 'connected' ? 'check' : status.state === 'checking' ? 'refresh' : status.state === 'idle' ? 'plus' : 'error'), t(`cooler.state.${s}`));
  }

  function renderBar() {
    if (disposed) return;
    const cfg = c();
    bar.replaceChildren(h('div', { class: 'panel wp-bar cooler-bar' },
      h('div', { class: 'param' }, h('label', {}, t('cooler.show')),
        switchEl(cfg.enabled !== false, v => save({ enabled: v }), t('cooler.showLabel'))),
      h('span', { class: 'grow' }),
      connPill()));
  }

  // prévia da tela com o ajuste (esticar, girar, mover): é o mesmo desenho que vai para o cooler (coolerStream.js)
  // o Brilho da tela fica na prévia, acima de "Esticar largura" (a prévia já mostra o brilho escolhido)
  const brightness = slider({ min: 10, max: 100, value: c().brightness, suffix: '%',
    onInput: v => editor.setFilter(`brightness(${v / 100})`), onChange: v => save({ brightness: v }) });
  const brightnessRow = h('div', { class: 'param', title: t('cooler.brightnessHint') }, h('label', {}, t('cooler.brightness')), brightness);
  // "Mostrar inteira / Preencher" saiu (a prévia faz o mesmo). Quem tinha Inteira gravado ganha, na primeira
  // vez que a imagem carrega aqui, o ajuste equivalente sobre Preencher — a tela do cooler continua igual.
  const screenAspect = () => { const d = status.device; return d?.width && d?.height ? [d.width, d.height] : [1, 1]; };
  const editor = transformEditor({ aspect: 1, fit: c().fit, value: c().transform, onCommit: v => save({ transform: v }), top: brightnessRow, onCrop: () => panel.recrop(),
    onMediaSize: (mw, mh) => {
      const cfg = c();
      if (!cfg.fit || cfg.fit === 'cover') return;
      const [W, H] = screenAspect();
      save({ fit: 'cover', transform: fitToCover(cfg.fit, mw, mh, W, H, cfg.transform) });
    } });
  previewBox.append(h('div', { class: 'panel cooler-preview' }, h('h3', {}, t('cooler.preview')), editor.el));
  function renderPreview() {
    if (disposed) return;
    const cfg = c();
    // proporção da tela conectada (as Gamdias redondas são 480×480; a BOREAS é retangular)
    const d = status.device;
    editor.setAspect(d?.width && d?.height ? d.width / d.height : 1);
    editor.setFit(cfg.fit || 'cover');
    editor.setValue(cfg.transform);
    editor.setFilter(`brightness(${cfg.brightness / 100})`);
    brightness.setValue(cfg.brightness);
    editor.setMedia(cfg.image ? imageUrl : null, false);
  }

  // o principal avisa quando conecta ou cai (reconexão automática): a tela acompanha sem precisar clicar
  const off = window.api.cooler.onState(s => {
    if (s.connected && status.state !== 'connected') { status = { state: 'connected', device: s.device }; renderBar(); renderPreview(); } // a proporção da prévia é a da tela achada
    else if (!s.connected && status.state === 'connected') { status = s.error && s.error.code !== 'missing' ? { state: s.error.code, device: s.device, error: s.error.message } : { state: 'missing' }; renderBar(); }
  });
  // ajustes mudados (aqui ou a imagem em uso foi excluída): barra, prévia e selo "No cooler" acompanham
  let hadImage = !!c().image;
  const offCooler = on('cooler', () => {
    renderBar(); renderPreview(); panel.refresh();
    if (!!c().image !== hadImage) { hadImage = !hadImage; check(); } // com a primeira imagem a tela é ligada; sem nenhuma, solta
  });
  renderBar(); renderPreview(); check();
  return () => { disposed = true; off(); offCooler(); panel.dispose(); };
}
