// Página Iluminação: prévia ao vivo (menor) com o bloco "Tocando agora" logo embaixo — efeito tocando (nome, descrição,
// favorito e opções), controles e a troca automática num lugar só — e os ajustes abaixo dele.
// No modo Efeito a biblioteca (Todos, Favoritos, Playlists, Descobrir) fica numa coluna vertical à direita.
// Um seletor deslizante alterna entre o modo Efeito (ajustes do efeito escolhido na aba Efeitos) e o modo Layout.
import { app, on, set, deviceSettings, saveDevice, deviceName, navigate } from '../state.js';
import { h, paramControl, slider, switchEl, prompt, confirmDialog, modal, toast, fmtTime, moreButton, requiredName, fillConsole, icon as ico } from '../ui.js';
import { t, fxName, fxDescription, fxScope } from '../i18n.js';
import { runner } from '../effectRunner.js';
import { CANVAS_W, CANVAS_H } from '../canvas.js';
import * as pb from '../playback.js';
import { currentItems } from '../sampler.js';
import * as L from '../layoutModel.js';
import { createLayoutEditor } from '../layoutEditor.js';
import { addToPlaylistDialog } from '../playlists.js';
import { hardwareSaveDialog } from '../hardwareSave.js';
import { renderEffects } from './effects.js';
import { isSoundMode, screenParamShown } from '../screenSource.js';
import { profilesPanel } from '../appProfiles.js';
import { togglePause } from '../quickControls.js';

/** Nome mostrado de um layout: o "Padrão" criado pelo app aparece traduzido (o nome guardado não muda). */
const layoutLabel = n => (n === 'Padrão' ? t('lighting.defaultLayout') : n); // i18n-dado

export function renderLighting(root, opts = {}) {
  const subs = [];
  const sub = (e, f) => subs.push(on(e, f));
  let tab = opts.tab || app.store.ui.lightingTab;
  let editor = null;
  let selection = [];
  let profiles = null; // painel "Perfis por programa", desenhado junto com os ajustes do efeito

  const canvas = h('canvas', { width: CANVAS_W, height: CANVAS_H });
  const ctx = canvas.getContext('2d');
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const pausedEl = h('div', { class: 'paused hidden', onclick: togglePause }, h('span', { class: 'paused-pill' }, ico('play', 'fill'), t('lighting.pausedPill')));
  // Ambiente da Tela ligado + modo Efeito: no lugar da prévia, a imagem "Anjo Caído Entre Nuvens Tempestuosas" (
  // antes eram as cenas Lo-Fi animadas). Uma imagem parada: nenhum custo enquanto está à vista.
  const lofiLayer = h('div', { class: 'lofi-layer angel-layer', 'aria-hidden': 'true' });
  const stage = h('div', { class: 'stage' }, canvas, overlay, pausedEl, lofiLayer);
  // bloco retangular "Tocando agora" logo abaixo da prévia (só no modo Efeito): cabeçalho do efeito, controles, troca automática
  const nowHead = h('div', { class: 'now-head' });
  const player = h('div', { class: 'now-player' });
  const autoBox = h('div', { class: 'now-auto', id: 'autoSwitch' });
  const nowCard = h('section', { class: 'card now-card', 'aria-label': t('lighting.nowPlaying') }, nowHead, player, h('div', { class: 'sep' }), autoBox);
  const below = h('div', { class: 'lt-below' });
  // biblioteca de efeitos (Todos, Favoritos, Playlists, Descobrir) à direita da prévia, só no modo Efeito.
  // Contêiner próprio: trocar de efeito redesenha "below", e a busca/rolagem da biblioteca continuam onde estavam.
  const library = h('div', { class: 'lt-library' });
  const libCol = h('aside', { class: 'lt-libcol', 'aria-label': t('effects.title') }, library);
  // ajustes: numa grade logo abaixo da prévia, como no Papel de Parede
  const side = h('div', { class: 'lt-settings' });
  const modeToggle = h('div', { class: 'mode-toggle' });
  const subtitle = h('div', { class: 'page-sub' });
  // o seletor Efeitos/Layout fica na linha do título, alinhado à borda direita da prévia (não à do app)
  const ltRoot = h('div', { class: 'lt stacked' },
    h('div', { class: 'lt-main' },
      h('div', { class: 'lt-head' }, h('div', { class: 'grow' }, h('h1', {}, t('lighting.title')), subtitle), modeToggle),
      h('div', { class: 'lt-stage' }, stage, nowCard),
      below, side),
    libCol);
  root.append(ltRoot);
  let disposeLibrary = null;
  function syncLibrary() {
    if (tab === 'effects' && !disposeLibrary) disposeLibrary = renderEffects(library);
    else if (tab !== 'effects' && disposeLibrary) { disposeLibrary(); disposeLibrary = null; library.replaceChildren(); }
    ltRoot.classList.toggle('with-lib', tab === 'effects');
    // no Layout, prévia à esquerda e Brilho, Layout e Itens à direita; embaixo da prévia só o dispositivo clicado
    ltRoot.classList.toggle('layout-split', tab === 'layouts');
    nowCard.hidden = tab !== 'effects';
    // Efeito: nome do efeito logo abaixo do "Tocando agora" e os ajustes depois; Layout: a lista vem antes da ajuda
    if (tab === 'effects') side.before(below); else below.before(side);
  }
  subs.push(() => disposeLibrary?.());

  const pSub = h('div', { class: 'player-sub' });
  const pPlay = h('button', { class: 'pbtn play', title: t('lighting.playPause'), onclick: togglePause });
  const pShuffle = h('button', { class: 'pbtn', title: t('lighting.shuffle'), onclick: () => pb.setShuffle(!app.store.timer.shuffle) }, ico('shuffle', 'fill'));
  player.append(
    h('div', { class: 'player-now' }, pSub),
    h('div', { class: 'player-ctrls' }, pShuffle,
      h('button', { class: 'pbtn', title: t('lighting.previous'), onclick: () => pb.previous() }, ico('prev', 'fill')),
      pPlay,
      h('button', { class: 'pbtn', title: t('lighting.next'), onclick: () => pb.next() }, ico('next', 'fill')),
      // espaço do tamanho de um botão: equilibra o botão de ordem aleatória do outro lado e centraliza o play
      h('span', { class: 'pbtn pbtn-spacer', 'aria-hidden': 'true' })));
  function renderPlayer() {
    const fx = pb.activeEffect();
    const tm = app.store.timer;
    const pl = tm.playlistId ? (app.store.playlists || []).find(p => p.id === tm.playlistId) : null;
    pSub.textContent = app.store.canvasPaused ? t('lighting.paused')
      : tm.active ? (pl ? t('lighting.nextInPlaylist', { time: fmtTime(pb.timerRemainingMs()), playlist: pl.name }) : t('lighting.nextIn', { time: fmtTime(pb.timerRemainingMs()) }))
      : fx ? t('lighting.by', { publisher: fx.publisher }) : '';
    const icon = app.store.canvasPaused ? 'play' : 'pauseSolid';
    if (pPlay.dataset.icon !== icon) { pPlay.dataset.icon = icon; pPlay.replaceChildren(ico(icon, 'fill')); } // chamado a cada 1 s com a troca ligada
    pShuffle.classList.toggle('on', !!tm.shuffle);
  }
  for (const e of ['effect', 'timer', 'paused']) sub(e, renderPlayer);
  // contagem regressiva da troca automática: só enquanto a aba está aberta e a troca ligada
  const countdown = setInterval(() => { if (app.store.timer.active) { renderPlayer(); renderAuto.tick?.(); } }, 1000);
  subs.push(() => clearInterval(countdown));
  renderPlayer();

  const img = ctx.createImageData(CANVAS_W, CANVAS_H);
  sub('frame', px => { img.data.set(px); ctx.putImageData(img, 0, 0); });
  // quadros inteiros só enquanto a prévia está à vista (com a imagem do anjo na frente, ninguém os vê)
  let releaseFrames = null;
  const wantPreview = on => {
    if (on && !releaseFrames) releaseFrames = runner.wantFrames();
    else if (!on && releaseFrames) { releaseFrames(); releaseFrames = null; }
  };
  subs.push(() => wantPreview(false));
  img.data.set(runner.latest); ctx.putImageData(img, 0, 0);

  // imagem do anjo: carregada só na primeira vez que aparece
  const lofiActive = () => tab === 'effects' && !!pb.activeEffect()?.screen;
  function syncLofi() {
    const on = lofiActive();
    // um aviso curto na própria imagem explica por que ela está ali
    if (on && !lofiLayer.firstChild) lofiLayer.append(h('img', { class: 'angel-img', src: 'assets/anjo-caido.jpg', alt: '', draggable: 'false', decoding: 'async' }),
      h('div', { class: 'angel-note' }, ico('info'), h('span', {}, t('lighting.angelNote'))));
    stage.classList.toggle('lofi-on', on);
    wantPreview(!on);
  }
  const updateStageBits = () => pausedEl.classList.toggle('hidden', !app.store.canvasPaused);
  sub('paused', updateStageBits);
  updateStageBits();

  // Intensidade = brilho geral de todos os dispositivos (0–125%): no painel Brilho do modo Layout e no Ajustes do efeito
  let intensity = null;
  function intensityParam() {
    intensity = slider({ max: L.MAX_BRIGHTNESS, value: L.globalBrightness(), suffix: '%', onInput: v => L.setGlobalBrightness(v), onChange: v => L.setGlobalBrightness(v, { persist: true }) });
    return h('div', { class: 'param', title: t('lighting.intensityHint') }, h('label', {}, t('lighting.intensity')), intensity);
  }
  const syncIntensity = () => intensity?.setValue(L.globalBrightness()); // mudado pela bandeja ou por um atalho
  sub('lightsOff', syncIntensity);
  function brightnessPanel() {
    return h('div', { class: 'panel lt-bright' }, h('h3', {}, t('lighting.brightness')),
      intensityParam());
  }

  function renderToggle() {
    modeToggle.innerHTML = '';
    modeToggle.classList.toggle('right', tab === 'layouts');
    modeToggle.append(
      h('span', { class: 'mt-thumb' }),
      h('button', { class: `mt-opt ${tab === 'effects' ? 'on' : ''}`, onclick: () => setTab('effects') }, t('lighting.modeEffect')),
      h('button', { class: `mt-opt ${tab === 'layouts' ? 'on' : ''}`, onclick: () => setTab('layouts') }, t('lighting.modeLayout')));
    modeToggle.title = t('lighting.modeHint');
  }

  function setTab(next) {
    tab = next;
    set('ui.lightingTab', next, { silent: true });
    renderToggle();
    subtitle.textContent = next === 'effects' ? t('lighting.subEffect') : t('lighting.subLayout');
    editor?.dispose();
    editor = null;
    overlay.innerHTML = '';
    overlay.style.pointerEvents = next === 'layouts' ? 'auto' : 'none';
    syncLofi();
    syncLibrary();
    if (next === 'effects') { renderEffectBelow(); renderEffectSide(); renderAuto(); }
    else {
      editor = createLayoutEditor(overlay, { onSelect: keys => { selection = keys; renderLayoutBelow(); renderLayoutSide(); } });
      if (opts.focusDevice) {
        editor.setSelection(currentItems().filter(i => i.deviceId === opts.focusDevice).map(i => i.key));
        opts.focusDevice = null;
      }
      renderLayoutSide();
      renderLayoutBelow();
    }
  }

  let consoleOpen = false;
  function renderEffectBelow() {
    below.innerHTML = '';
    nowHead.innerHTML = '';
    const label = h('div', { class: 'player-label' }, t('lighting.nowPlaying'));
    const fx = pb.activeEffect();
    if (!fx) {
      nowHead.append(h('div', { class: 'grow' }, label, h('div', { class: 'lt-fx-name' }, t('lighting.noEffect')),
        h('div', { class: 'muted', style: { marginTop: '4px' } }, t('lighting.nothingPlaying'))),
        h('button', { class: 'btn sm primary', onclick: () => libCol.querySelector('input, .tab')?.focus() }, t('lighting.pickInEffects')));
      renderEffectBelow.drawConsole = null;
      return;
    }
    if (fx.screen) {
      // Ambiente da Tela: a imagem do anjo ocupa a prévia; aqui só o que está acontecendo e o atalho
      nowHead.append(h('div', { class: 'grow' }, label, h('div', { class: 'lt-fx-name' }, fxName(fx)),
        h('div', { class: 'muted', style: { marginTop: '4px' } }, t(isSoundMode(pb.paramsFor(fx)) ? 'lighting.lofiOnSound' : 'lighting.lofiOnScreen'))),
        h('div', { class: 'row' }, gravarButton(fx), h('button', { class: 'btn sm primary', onclick: () => navigate('screen') }, t('lighting.openScreen'))));
      renderEffectBelow.drawConsole = null;
      return;
    }
    const fav = pb.isFavorite(fx.id);
    const desc = fxDescription(fx);
    nowHead.append(
      h('div', { class: 'grow' }, label,
        h('div', { class: 'lt-fx-name' }, fxName(fx)),
        desc ? h('div', { class: 'muted', style: { marginTop: '4px' } }, desc) : null),
      h('div', { class: 'row' },
        h('button', { class: `star ${fav ? 'on' : ''}`, title: fav ? t('effects.unfavorite') : t('effects.favorite'), 'aria-pressed': String(fav), onclick: () => pb.toggleFavorite(fx.id) }, ico('star')),
        moreButton(() => [
          { label: t('effects.addToPlaylist'), action: () => addToPlaylistDialog(fx.id) },
          { label: consoleOpen ? t('lighting.hideConsole') : t('lighting.showConsole'), action: () => { consoleOpen = !consoleOpen; renderEffectBelow(); } }]),
        gravarButton(fx))); // Gravar à direita dos três pontinhos
    if (consoleOpen) {
      const con = h('div', { class: 'console' });
      const draw = () => fillConsole(con, runner.consoleLines);
      draw();
      renderEffectBelow.drawConsole = draw;
      below.append(h('div', { class: 'panel' },
        h('div', { class: 'row' }, h('h3', { class: 'grow', style: { margin: 0 } }, t('lighting.console')), h('button', { class: 'btn sm', onclick: () => runner.clearConsole() }, t('lighting.clear'))),
        h('div', { style: { height: '8px' } }), con));
    } else renderEffectBelow.drawConsole = null;
  }

  // Ações rápidas acima do Brilho: "Gravar no hardware" e "Preset". O pop-up de Preset concentra tudo dos presets
  // do efeito (salvar os ajustes atuais, aplicar, excluir); o "Restaurar padrão" fica no painel.
  function presetDialog(fx) {
    const input = h('input', { class: 'input grow', placeholder: t('lighting.presetPlaceholder'), 'aria-label': t('lighting.presetName'), autocomplete: 'off' });
    const err = h('div', { class: 'dim', role: 'alert', style: { color: 'var(--danger)', minHeight: '16px' } });
    const list = h('div', { class: 'preset-list' });
    const drawList = () => {
      const names = Object.keys(pb.presetsFor(fx));
      list.replaceChildren(...(names.length ? names.map(n => h('div', { class: 'preset-row' },
        h('button', { class: 'btn sm ghost grow preset-apply', title: t('lighting.presetApplyHint'), onclick: () => { pb.applyPreset(fx, n); toast(t('lighting.presetApplied', { name: n })); } }, n),
        h('button', { class: 'btn sm ghost icon', title: t('lighting.deleteNamed', { name: n }), 'aria-label': t('lighting.deleteNamed', { name: n }), onclick: async () => {
          if (await confirmDialog(t('lighting.deletePreset'), t('lighting.deletePresetText', { name: n }), t('common.delete'), true)) { pb.deletePreset(fx, n); drawList(); }
        } }, ico('trash'))))
        : [h('div', { class: 'dim' }, t('lighting.noPresets'))]));
    };
    const save = async () => {
      const name = input.value.trim(), e = requiredName(name);
      if (e) { err.textContent = e; input.focus(); return; }
      if (name in pb.presetsFor(fx) && !await confirmDialog(t('lighting.presetExistsTitle'), t('lighting.presetExistsText', { name }), t('lighting.presetReplace'))) return;
      pb.savePreset(fx, name); toast(t('lighting.presetSaved'));
      input.value = ''; err.textContent = ''; drawList();
    };
    input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); save(); } };
    drawList();
    const body = h('div', { class: 'col', style: { width: '420px' } },
      h('div', { class: 'dim' }, t('lighting.presetsHint')),
      h('div', { class: 'row' }, input, h('button', { class: 'btn primary', onclick: save }, ico('plus'), t('common.save'))), err,
      h('h3', { style: { margin: '4px 0 0' } }, t('lighting.presets')), list);
    return modal(t('lighting.presetButton'), body, [{ label: t('common.close'), primary: true }]);
  }
  // "Gravar" mora no bloco "Tocando agora"; "Preset" no cabeçalho do painel "Ajustes do efeito"
  function gravarButton(fx) {
    return h('button', { class: 'btn sm', title: t('hwsave.buttonHint'), disabled: !fx, onclick: hardwareSaveDialog }, ico('download'), t('hwsave.storeButton'));
  }
  function presetButton(fx) {
    return h('button', { class: 'btn sm', title: t('lighting.presetsHint'), disabled: !fx, onclick: () => fx && presetDialog(fx) }, ico('plus'), t('lighting.presetButton'));
  }

  function renderEffectSide() {
    side.innerHTML = '';
    side.classList.remove('layout-mode');
    const fx = pb.activeEffect();
    // Brilho e Ajustes do efeito num painel só (a intensidade geral vem primeiro), com o Preset no cabeçalho
    const paramsPanel = h('div', { class: 'panel fx-settings' },
      h('div', { class: 'panel-head' }, h('h3', {}, t('lighting.effectSettings')), presetButton(fx)),
      intensityParam());
    side.append(paramsPanel);
    // perfis por programa ao lado dos ajustes do efeito
    profiles = profilesPanel();
    side.append(profiles.el);
    if (fx) {
      const params = pb.paramsFor(fx);
      // velocidade da animação: funciona em qualquer efeito; some quando o efeito já traz a sua própria e no
      // Ambiente da Tela (que segue a tela, não tem animação)
      if (!pb.hasOwnSpeed(fx) && !fx.screen) {
        paramsPanel.append(h('div', { class: 'param', title: t('lighting.speedHint') }, h('label', {}, t('lighting.speed')),
          slider({ min: 10, max: 300, step: 5, value: pb.speedFor(fx), suffix: '%', onInput: v => pb.setEffectSpeed(fx, v) })));
      }
      for (const p of fx.properties) {
        if (fx.screen && !screenParamShown(p.property, params)) continue; // Ambiente da Tela: só os da função escolhida
        paramsPanel.append(paramControl(p, params[p.property], v => { pb.setEffectParam(fx, p.property, v); if (p.property === 'react') renderEffectSide(); }, fxScope(fx)));
      }
      // "Restaurar padrão" à esquerda, abaixo do último ajuste
      paramsPanel.append(h('div', { class: 'row fx-reset' },
        h('button', { class: 'btn sm', onclick: () => { pb.resetEffectParams(fx); toast(t('lighting.resetDone')); } }, t('lighting.resetButton'))));

    }
  }

  // troca automática: dentro do bloco "Tocando agora"
  let editingAuto = false;
  function renderAuto() {
    autoBox.innerHTML = '';
    const tm = app.store.timer;
    const pls = app.store.playlists || [];
    const unitSel = h('select', { class: 'input', 'aria-label': t('lighting.every') }, [['1', t('lighting.seconds')], ['60', t('lighting.minutes')], ['3600', t('lighting.hours')]].map(([v, l]) => h('option', { value: v }, l)));
    const best = tm.intervalSec % 3600 === 0 ? 3600 : tm.intervalSec % 60 === 0 ? 60 : 1;
    unitSel.value = String(best);
    const amount = h('input', { class: 'input num', type: 'number', min: 1, value: tm.intervalSec / best, 'aria-label': t('lighting.every') });
    const plSel = h('select', { class: 'input', 'aria-label': t('lighting.queue') }, h('option', { value: '' }, t('lighting.allEffects')), pls.map(p => h('option', { value: p.id, selected: p.id === tm.playlistId }, p.name)));
    const remaining = h('span', { class: 'dim' });
    // mexer no tempo ou na fila já vale (e fica gravado); o bloco não é redesenhado para não tirar o foco do campo
    const save = () => {
      editingAuto = true;
      pb.configureTimer(Number(amount.value) * Number(unitSel.value), plSel.value);
      editingAuto = false;
      amount.value = app.store.timer.intervalSec / Number(unitSel.value);
    };
    for (const el of [amount, unitSel, plSel]) el.onchange = save;
    autoBox.append(
      h('div', { class: 'player-label' }, t('lighting.autoSwitch')),
      h('div', { class: 'now-auto-row' },
        h('div', { class: 'row' }, h('span', { class: 'dim' }, t('lighting.every')), amount, unitSel),
        h('div', { class: 'row grow' }, h('span', { class: 'dim' }, t('lighting.queue')), plSel),
        h('div', { class: 'row' },
          tm.active
            ? h('button', { class: 'btn sm danger', onclick: () => pb.stopTimer() }, ico('stop', 'fill'), t('effects.stop'))
            : h('button', { class: 'btn sm primary', onclick: () => pb.startTimer(Number(amount.value) * Number(unitSel.value), plSel.value) }, ico('play', 'fill'), t('lighting.start')),
          remaining)));
    const tick = () => { remaining.textContent = app.store.timer.active ? t('lighting.nextInLower', { time: fmtTime(pb.timerRemainingMs()) }) : ''; };
    tick();
    renderAuto.tick = tick;
  }

  sub('effect', () => { syncLofi(); if (tab === 'effects') { renderEffectBelow(); renderEffectSide(); renderAuto(); } });
  sub('timer', () => { if (tab === 'effects' && !editingAuto) renderAuto(); });
  sub('store', path => {
    if (path === 'globalBrightness') syncIntensity();
    else if (tab !== 'effects') return;
    else if (path === 'playlists') renderAuto();
    else if (path === 'favorites') renderEffectBelow();
  });
  sub('profiles', () => { if (tab === 'effects') profiles?.draw(); });
  sub('fxconsole', () => renderEffectBelow.drawConsole?.());

  function renderLayoutSide() {
    side.innerHTML = '';
    side.classList.add('layout-mode'); // Brilho, Layout e Itens empilhados na coluna à direita da prévia
    const Ls = app.store.layouts;
    const dirty = L.isDirty();
    const sel = h('select', { class: 'input grow', 'aria-label': t('lighting.layout'), onchange: async e => {
      if (L.isDirty() && !await confirmDialog(t('lighting.unsavedTitle'), t('lighting.unsavedText'), t('lighting.switch'))) { e.target.value = Ls.current; return; }
      L.loadLayout(e.target.value); editor?.setSelection([]); renderLayoutSide();
    } }, L.layoutNames().map(n => h('option', { value: n, selected: n === Ls.current }, layoutLabel(n))));
    const newName = v => requiredName(v) || (/[\\/]/.test(v) ? t('lighting.badName') : Ls.list[v] ? t('lighting.exists') : null);
    side.append(
      brightnessPanel(),
      h('div', { class: 'panel col lt-layout-panel' },
        h('div', { class: 'row' }, h('h3', { class: 'grow', style: { margin: 0 } }, t('lighting.layout')),
          dirty ? h('span', { class: 'chip warn' }, t('lighting.notSaved')) : null,
          h('button', { class: 'btn sm ghost icon', title: t('lighting.undo'), onclick: () => editor?.undo() }, ico('undo')),
          h('button', { class: 'btn sm ghost icon', title: t('lighting.redo'), onclick: () => editor?.redo() }, ico('redo'))),
        h('div', { class: 'row' }, sel,
          dirty ? h('button', { class: 'btn sm primary', onclick: () => { L.saveLayout(); toast(t('lighting.layoutSaved')); renderLayoutSide(); } }, t('common.save')) : null,
          moreButton(() => [
            { label: t('lighting.saveAsMenu'), action: async () => {
              const n = await prompt(t('lighting.saveAs'), { label: t('lighting.newLayoutName'), validate: newName });
              if (n) { L.saveLayout(n); toast(t('lighting.layoutCreated', { name: n })); renderLayoutSide(); }
            } },
            { label: t('lighting.newEmptyMenu'), action: async () => {
              const n = await prompt(t('lighting.newEmpty'), { label: t('effects.name'), validate: newName });
              if (n) { L.newLayout(n); renderLayoutSide(); editor?.render(); }
            } },
            { label: t('lighting.discard'), disabled: !L.isDirty(), action: () => { L.loadLayout(Ls.current); editor?.render(); renderLayoutSide(); toast(t('lighting.discarded')); } },
            '-',
            { label: t('lighting.autoArrange'), action: async () => {
              if (!await confirmDialog(t('lighting.autoArrange'), t('lighting.autoArrangeText'), t('lighting.arrange'))) return;
              editor?.record();
              L.autoArrange(currentItems()); editor?.render(); renderLayoutSide(); toast(t('lighting.arranged'));
            } },
            { label: t('lighting.shortcuts'), action: shortcutsHelp },
            '-',
            { label: t('lighting.deleteNamed', { name: layoutLabel(Ls.current) }), disabled: L.layoutNames().length < 2, action: async () => {
              if (await confirmDialog(t('lighting.deleteLayout'), t('lighting.deleteLayoutText', { name: layoutLabel(Ls.current) }), t('common.delete'), true)) { L.deleteLayout(Ls.current); editor?.render(); renderLayoutSide(); }
            } }])),
        h('div', { class: 'param' }, h('label', {}, t('lighting.layoutBrightness')), slider({ value: L.layoutBrightness(), suffix: '%', onInput: v => L.setLayoutBrightness(v), onChange: v => L.setLayoutBrightness(v, { persist: true }) })),
        h('div', { class: 'row' }, h('span', { class: 'grow muted' }, t('lighting.showLeds')), switchEl(app.store.ui.showLeds !== false, v => { set('ui.showLeds', v, { silent: true }); editor?.render(); })),
        h('div', { class: 'row' }, h('span', { class: 'grow muted' }, t('lighting.showGrid')), switchEl(app.store.ui.showGrid !== false, v => { set('ui.showGrid', v, { silent: true }); editor?.render(); }))));

    const items = currentItems();
    const tree = h('div', { class: 'panel dev-tree' });
    const groups = new Map();
    for (const it of items) { if (!groups.has(it.deviceId)) groups.set(it.deviceId, []); groups.get(it.deviceId).push(it); }
    const allHidden = items.length && items.every(i => L.itemTransform(i).hidden);
    tree.append(h('div', { class: 'row', style: { marginBottom: '6px' } }, h('h3', { class: 'grow', style: { margin: 0 } }, t('lighting.items', { n: items.length })),
      h('button', { class: 'btn sm ghost', onclick: () => { editor?.record(); for (const i of items) L.itemTransform(i).hidden = !allHidden; L.persistWorking(); editor?.render(); renderLayoutSide(); } }, allHidden ? t('lighting.showAll') : t('lighting.hideAll'))));
    if (!items.length) tree.append(h('div', { class: 'dim' }, t('lighting.noDevices')));
    for (const [devId, list] of groups) {
      const dev = app.devices.get(devId);
      // setinha na frente do hardware recolhe/expande os LEDs dele (lembrado entre aberturas)
      const collapsed = (app.store.ui.layoutCollapsed || []).includes(devId);
      const grp = h('div', { class: `grp ${collapsed ? 'collapsed' : ''}` });
      grp.append(h('button', { class: 'grp-head', 'aria-expanded': String(!collapsed), onclick: () => {
        const cur = new Set(app.store.ui.layoutCollapsed || []);
        if (cur.has(devId)) cur.delete(devId); else cur.add(devId);
        set('ui.layoutCollapsed', [...cur], { silent: true });
        renderLayoutSide();
      } }, ico('chevron'), h('span', { class: 'grow' }, dev ? deviceName(dev) : devId), h('span', { class: 'dim' }, `${list.length}`)));
      if (!collapsed) for (const it of list) {
        const tf = L.itemTransform(it);
        grp.append(h('div', { class: `node child ${selection.includes(it.key) ? 'sel' : ''}`, onclick: e => {
          if (tf.hidden) return;
          editor?.setSelection(e.ctrlKey ? [...new Set([...selection, it.key])] : [it.key]);
        } },
          h('button', { class: 'eye', title: tf.hidden ? t('lighting.show') : t('lighting.hide'), onclick: e => { e.stopPropagation(); editor?.record(); tf.hidden = !tf.hidden; L.persistWorking(); editor?.render(); renderLayoutSide(); } }, ico(tf.hidden ? 'eyeOff' : 'eye')),
          h('span', { class: 'grow', style: { opacity: tf.hidden ? 0.5 : 1 } }, it.name),
          h('span', { class: 'dim' }, `${it.leds.length}`)));
      }
      tree.append(grp);
    }
    side.append(tree);
  }

  function shortcutsHelp() {
    const rows = ['click', 'drag', 'arrows', 'alt', 'qe', 'shiftRotate', 'undo', 'copy', 'selectAll', 'esc', 'right']
      .map(k => [t(`lighting.key.${k}`), t(`lighting.keyDo.${k}`)]);
    modal(t('lighting.shortcutsTitle'), h('div', { class: 'col' }, rows.map(([k, v]) => h('div', { class: 'row' }, h('b', { style: { width: '200px' } }, k), h('span', { class: 'muted' }, v)))), [{ label: t('common.close'), primary: true }]);
  }

  // forma livre (cobrinha): fitas dos conectores ARGB e pentes de memória. Moldar = arrastar a cabeça ou a cauda e o
  // corpo segue célula por célula, como no jogo da cobrinha (U com pontas retas, zigue-zague, espiral…)
  function shapePanel(items) {
    if (items.length !== 1 || !L.canShape(items[0])) return null;
    const it = items[0], tf = L.itemTransform(it), on = editor.shaping() === it.key, ruler = on && editor.tool() === 'ruler';
    return h('div', { class: 'col', style: { marginTop: '10px', gap: '6px' } },
      h('div', { class: 'row wrap' },
        h('button', { class: `btn sm ${on ? 'primary' : ''}`, onclick: () => { editor.shape(on ? null : it.key); renderLayoutBelow(); } }, on ? t('lighting.shapeDone') : t('lighting.shapeEdit')),
        on ? h('button', { class: `btn sm ${ruler ? 'primary' : ''}`, 'aria-pressed': String(ruler), title: t('lighting.shapeRulerTip'), onclick: () => { editor.setTool(ruler ? 'snake' : 'ruler'); renderLayoutBelow(); } }, t(ruler ? 'lighting.shapeRulerOff' : 'lighting.shapeRuler')) : null,
        L.hasPath(it, tf) ? h('button', { class: 'btn sm ghost', onclick: () => { editor.straighten(); renderLayoutBelow(); } }, t('lighting.shapeReset')) : null),
      ruler
        // régua: explica o que ela faz e os dois passos, com a legenda das cores do canvas
        ? h('div', { class: 'ruler-help' },
            h('b', {}, t('lighting.rulerTitle')),
            h('div', { class: 'dim' }, t('lighting.rulerWhat')),
            h('ol', {}, h('li', {}, t('lighting.rulerHow1')), h('li', {}, t('lighting.rulerHow2'))),
            h('div', { class: 'ruler-legend' },
              h('span', {}, h('i', { class: 'sw sw-a' }), t('lighting.rulerLegendStart')),
              h('span', {}, h('i', { class: 'sw sw-range' }), t('lighting.rulerLegendRange')),
              h('span', {}, h('i', { class: 'sw sw-preview' }), t('lighting.rulerLegendPreview'))),
            h('div', { class: 'dim' }, t('lighting.rulerNote')))
        : h('div', { class: 'dim' }, t(on ? 'lighting.shapeEditing' : 'lighting.shapeHint')));
  }

  function renderLayoutBelow() {
    below.innerHTML = '';
    const items = currentItems().filter(i => selection.includes(i.key));
    if (!items.length) return; // nada selecionado: sem painel
    const first = items[0];
    const tf = L.itemTransform(first);
    const multi = items.length > 1;
    const numIn = (label, key, step = 1) => h('div', { class: 'row' }, h('span', { class: 'dim', style: { width: '56px' } }, label),
      h('input', { class: 'input num', type: 'number', step, value: +(+tf[key]).toFixed(2), 'aria-label': label, onchange: e => {
        const v = e.target.value === '' ? NaN : Number(e.target.value);
        if (Number.isFinite(v)) editor.mutate((tt, it) => {
          tt[key] = key === 'rotation' ? ((v % 360) + 360) % 360 : key === 'scale' ? Math.min(60, Math.max(0.5, v)) : v;
          editor.keepVisible(it, tt);
        });
        renderLayoutBelow();
      } }));
    const devS = deviceSettings(first.deviceId);
    const info = [t('lighting.grid', { w: first.w, h: first.h }), t('lighting.leds', { n: first.leds.length }),
      first.kind === 'component' ? t('lighting.componentOf', { channel: first.channel }) : null].filter(Boolean).join(' · ');
    below.append(h('div', { class: 'panel' },
      h('div', { class: 'row wrap', style: { marginBottom: '12px' } },
        h('b', { class: 'grow' }, multi ? t('lighting.selected', { n: items.length }) : first.name),
        h('button', { class: 'btn sm', onclick: () => editor.center() }, t('lighting.center')),
        moreButton(() => [
          { label: t('lighting.resetPosition'), action: () => { editor.reset(); renderLayoutBelow(); } },
          multi ? { label: t('lighting.alignH'), action: () => editor.align('h') } : null,
          multi ? { label: t('lighting.alignV'), action: () => editor.align('v') } : null,
          !multi ? { label: t('lighting.openDevice'), action: () => navigate('devices', { deviceId: first.deviceId }) } : null])),
      h('div', { class: 'row wrap', style: { gap: '16px' } }, numIn('X', 'x', 0.5), numIn('Y', 'y', 0.5), numIn(t('lighting.scale'), 'scale', 0.25), numIn(t('lighting.rotation'), 'rotation', 1),
        h('div', { class: 'row' }, h('span', { class: 'dim' }, t('lighting.invertX')), switchEl(tf.invertX, v => editor.mutate(tt => { tt.invertX = v; }))),
        h('div', { class: 'row' }, h('span', { class: 'dim' }, t('lighting.invertY')), switchEl(tf.invertY, v => editor.mutate(tt => { tt.invertY = v; })))),
      shapePanel(items),
      h('div', { class: 'param', style: { marginTop: '8px' } }, h('label', {}, multi ? t('lighting.devicesBrightness') : t('lighting.deviceBrightness')),
        slider({ value: devS.brightness, suffix: '%', onInput: v => { for (const it of items) deviceSettings(it.deviceId).brightness = v; }, onChange: () => { for (const id of new Set(items.map(i => i.deviceId))) saveDevice(id); } })),
      h('div', { class: 'dim' }, info)));
  }
  sub('layoutchange', () => { if (tab === 'layouts') { renderLayoutBelow(); renderLayoutSide(); } });
  sub('devices', () => { if (tab === 'layouts') { editor?.render(); renderLayoutSide(); } });
  sub('layout', () => { if (tab === 'layouts') { editor?.render(); renderLayoutSide(); } });

  setTab(tab);
  return () => { subs.forEach(u => u()); editor?.dispose(); };
}
