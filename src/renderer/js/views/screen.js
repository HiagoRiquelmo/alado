// Aba Ambiente da Tela: liga/desliga o modo em que os LEDs seguem o monitor, mostra o que eles estão vendo
// e reúne os ajustes da imagem e da reação ao som (clima da música do PC).
// Prévia (v2.8): o que os LEDs veem agora, como uma tela coberta de pontos (ledPreview.js); "Mostrar dispositivos"
// contorna a área que cada dispositivo lê. Antes era a própria captura ampliada, que mostrava a janela do Alado
// dentro dela mesma (efeito túnel).
// Layout: a chave Ligado e o seletor Tela ↔ Som ficam na linha do título (é o ajuste "Reagir ao som": Tela =
// 'Nenhuma', Som = 'Som do PC'). v2.8: prévia à esquerda; à direita, os botões (dispositivos, layout) e os ajustes.
// v2.9: a chave e o seletor ficam alinhados à borda direita da prévia (não à do app); a chave diz Ligado/Desligado.
import { app, on, set, get, effectById, navigate } from '../state.js';
import { h, icon, paramControl, switchEl, toast, confirmDialog } from '../ui.js';
import { runner } from '../effectRunner.js';
import { t } from '../i18n.js';
import * as pb from '../playback.js';
import { createMixer } from '../mixer.js';
import { AXIS_GRADIENTS } from '../soundReact.js';
import { isSoundMode, SCREEN_PARAMS, detailValue } from '../screenSource.js';
import { deviceRegions } from '../sampler.js';
import { createLedPreview, DOT_DENSITIES, DEFAULT_DENSITY } from '../ledPreview.js';

export function renderScreen(root) {
  const subs = [];
  const fx = app.effects.find(e => e.screen);
  if (!fx) { root.append(h('div', { class: 'page' }, h('div', { class: 'empty' }, t('screen.missing')))); return null; }

  const isOn = () => get('activeEffect') === fx.id;
  async function toggle(want) {
    if (want) {
      if (!isOn()) set('screenPrevEffect', get('activeEffect'), { silent: true });
      if (await pb.applyEffect(fx.id)) toast(t('screen.turnedOn'));
    } else {
      // o efeito anterior pode ter sido removido: cai para a Cor Sólida; só avisa "desligado" se desligou de fato
      let back = effectById(app.store.screenPrevEffect);
      if (!back || back.screen) back = pb.fallbackEffect();
      let ok = !!back && await pb.applyEffect(back.id);
      if (!ok && back && isOn()) { const fb = pb.fallbackEffect(); ok = !!fb && fb.id !== back.id && await pb.applyEffect(fb.id); }
      if (ok) toast(t('screen.turnedOff'));
    }
    renderSide(); // a chave mostra o estado real (inclusive quando a troca falhou)
  }

  const canvas = h('canvas', { class: 'led-preview', 'aria-hidden': 'true' });
  // desligado: os pontos ficam apagados e só este aviso discreto embaixo
  const offNote = h('div', { class: 'paused screen-off' }, h('span', { class: 'paused-pill' }, t('screen.turnedOff')));
  // "Som do PC": no lugar da prévia da tela, o mixer com as colunas de volume nas cores da música (mixer.js)
  const mixerLayer = h('div', { class: 'mixer-layer' });
  const explain = h('div', { class: 'dim' });
  const explainBox = h('div', { class: 'lt-below', hidden: true }, h('div', { class: 'panel' }, explain)); // só com o mixer ligado
  const side = h('div', { class: 'lt-settings' });
  // acima dos ajustes: ir ao layout dos dispositivos e ligar/desligar os contornos deles na prévia
  const showDevices = () => !!app.store.ui.screenShowDevices;
  const devicesBtn = h('button', { class: 'btn sm', title: t('screen.devicesToggleHint'),
    onclick: () => { set('ui.screenShowDevices', !showDevices(), { silent: true }); syncDevicesBtn(); preview.refresh(); } });
  function syncDevicesBtn() {
    const on = showDevices();
    devicesBtn.classList.toggle('on', on);
    devicesBtn.setAttribute('aria-pressed', String(on));
    devicesBtn.replaceChildren(icon(on ? 'eye' : 'eyeOff'), h('span', {}, t('screen.devicesToggle')));
  }
  const actions = h('div', { class: 'scr-actions' },
    devicesBtn,
    h('button', { class: 'btn sm', title: t('screen.layoutButtonHint'), onclick: () => navigate('lighting', { tab: 'layouts' }) },
      icon('grid'), h('span', {}, t('screen.layoutButton'))));
  const controls = h('div', { class: 'lt-controls' });
  const status = h('div', { class: 'dim', 'aria-live': 'polite' });
  const meter = h('div', { class: 'sr-meter' }, h('i'));
  // clima da música: duas réguas fixas (Triste ↔ Alegre e Calmo ↔ Raiva), cada uma pintada com a sua gama de cor;
  // só a bolinha branca anda. Embaixo, o tom da música (maior/menor) e as três cores que estão indo para os LEDs.
  const grad = stops => `linear-gradient(90deg, ${stops.map((c, i) => `rgb(${c.join(',')}) ${Math.round(i * 100 / (stops.length - 1))}%`).join(', ')})`;
  const axis = (left, right, stops) => {
    const dot = h('i');
    const el = h('div', { class: 'sr-axis' }, h('div', { class: 'sr-axis-labels' }, h('span', {}, left), h('span', {}, right)),
      h('div', { class: 'sr-axis-bar', style: { background: grad(stops) } }, dot));
    return { dot, el };
  };
  const vAxis = axis(t('screen.axisSad'), t('screen.axisHappy'), AXIS_GRADIENTS.valence);
  const aAxis = axis(t('screen.axisCalm'), t('screen.axisAngry'), AXIS_GRADIENTS.agitation);
  const swatches = h('div', { class: 'sr-swatches', title: t('screen.toneNow') }, h('i'), h('i'), h('i'));
  const keyLine = h('div', { class: 'sr-key', title: t('screen.keyHint') });
  const moodBox = h('div', { class: 'sr-mood' }, vAxis.el, aAxis.el, keyLine, h('div', { class: 'dim sr-tone-label' }, t('screen.toneNow')), swatches);
  root.append(h('div', { class: 'lt stacked scr-page' },
    h('div', { class: 'lt-main' },
      h('div', { class: 'scr-split' },
        h('div', { class: 'lt-head' }, h('div', { class: 'grow' }, h('h1', {}, t('screen.title')),
          h('div', { class: 'page-sub' }, t('screen.subtitle'))), controls),
        actions,
        h('div', { class: 'scr-left' }, h('div', { class: 'lt-stage' }, h('div', { class: 'stage' }, canvas, mixerLayer, offNote)), explainBox),
        h('div', { class: 'scr-right' }, side)))));

  // Tela ↔ Som: grava o "Reagir ao som". Desligado, só guarda a escolha (o efeito que está rodando é outro).
  function setMode(sound) {
    const v = sound ? 'Som do PC' : 'Nenhuma'; // i18n-dado: valores do <meta values> do efeito
    if (isOn()) pb.setEffectParam(fx, 'react', v);
    else {
      const all = app.store.effectParams;
      all[fx.id] = { ...(all[fx.id] || {}), react: v };
      set('effectParams', all, { silent: true });
    }
    renderSide();
  }
  // a chave diz o estado: Ligado / Desligado (muda na hora do clique; renderSide confirma o estado real depois)
  function powerSwitch() {
    const label = h('label', {}, t(isOn() ? 'screen.on' : 'screen.off'));
    return h('div', { class: 'param lt-power' }, label, switchEl(isOn(), v => { label.textContent = t(v ? 'screen.on' : 'screen.off'); toggle(v); }, t('screen.toggleLabel')));
  }
  function renderControls(sound) {
    controls.replaceChildren(
      powerSwitch(),
      h('div', { class: `mode-toggle ${sound ? 'right' : ''}`, role: 'radiogroup', 'aria-label': t('screen.modeHint'), title: t('screen.modeHint') },
        h('span', { class: 'mt-thumb' }),
        h('button', { class: `mt-opt ${sound ? '' : 'on'}`, role: 'radio', 'aria-checked': String(!sound), onclick: () => sound && setMode(false) }, t('screen.modeScreen')),
        h('button', { class: `mt-opt ${sound ? 'on' : ''}`, role: 'radio', 'aria-checked': String(sound), onclick: () => !sound && setMode(true) }, t('screen.modeSound'))));
  }

  // v2.11: densidade das bolinhas da prévia (logo abaixo da Taxa de captura). Só muda o desenho da prévia nesta aba:
  // a captura e o que vai para os LEDs continuam iguais. Guardada em ui.screenDotDensity.
  const density = () => (DOT_DENSITIES[app.store.ui.screenDotDensity] ? app.store.ui.screenDotDensity : DEFAULT_DENSITY);
  function densityControl() {
    const id = 'scr-dot-density';
    return h('div', { class: 'param', title: t('screen.dotDensityHint') }, h('label', { for: id }, t('screen.dotDensity')),
      h('div', { class: 'ctl' }, h('select', { id, class: 'input grow', onchange: e => {
        set('ui.screenDotDensity', e.target.value, { silent: true });
        preview.setDensity(e.target.value);
      } }, Object.keys(DOT_DENSITIES).map(k => h('option', { value: k, selected: k === density() }, t(`screen.dotDensity.${k}`))))));
  }

  // v2.12: "Restaurar" (abaixo da Densidade dos pontos): volta os ajustes da Imagem (Detalhe, Saturação, Brilho,
  // Taxa de captura) aos padrões do efeito e a densidade da prévia ao padrão. Pergunta antes.
  function resetButton() {
    return h('div', { class: 'scr-reset' }, h('button', { class: 'btn sm', title: t('screen.resetHint'), onclick: async () => {
      if (!await confirmDialog(t('screen.resetTitle'), t('screen.resetText'), t('screen.reset'))) return;
      const defaults = Object.fromEntries(SCREEN_PARAMS.image.map(n => [n, fx.properties.find(p => p.property === n)?.default]).filter(([, v]) => v !== undefined));
      if (isOn()) for (const [n, v] of Object.entries(defaults)) pb.setEffectParam(fx, n, v);
      else { // desligado: só grava (o efeito que está rodando é outro)
        const all = app.store.effectParams;
        all[fx.id] = { ...(all[fx.id] || {}), ...defaults };
        set('effectParams', all, { silent: true });
      }
      set('ui.screenDotDensity', DEFAULT_DENSITY, { silent: true });
      preview.setDensity(DEFAULT_DENSITY);
      toast(t('screen.resetDone'));
      renderSide();
    } }, icon('refresh'), h('span', {}, t('screen.reset'))));
  }

  function renderSide() {
    const params = pb.paramsFor(fx);
    const control = name => {
      const p = fx.properties.find(x => x.property === name);
      if (!p) return null;
      // Detalhe salvo antes da v2.8 pode ser o nome da lista antiga ("Médio"): a barra mostra o número equivalente
      const value = name === 'detail' ? detailValue(params.detail) : params[name];
      return paramControl(p, value, v => setParam(name, v), 'screen');
    };
    // 120 por segundo pesa mais no PC: só com o aviso aceito (cancelar volta a lista para o valor de antes)
    async function setParam(name, v) {
      if (name === 'captureRate' && String(v) === '120' && String(pb.paramsFor(fx).captureRate) !== '120') {
        const ok = await confirmDialog(t('screen.rate120Title'), t('screen.rate120Text'), t('screen.rate120Ok'));
        if (!ok) { renderSide(); return; }
      }
      pb.setEffectParam(fx, name, v);
      if (name === 'react') renderSide();
    }
    const sound = isSoundMode(params);
    // (replaceChildren escreveria "null" como texto no lugar dos painéis que não se aplicam)
    renderControls(sound);
    // Som (26.12.12): "Reagir ao som" numa faixa horizontal de largura inteira logo abaixo da tela; embaixo dela,
    // "Ouvindo agora" à esquerda e "Calibração da emoção" à direita
    side.classList.toggle('sound-mode', sound);
    side.replaceChildren(...[
      // Imagem: só na função Tela
      !sound ? h('div', { class: 'panel' }, h('h3', {}, t('screen.image')), SCREEN_PARAMS.image.map(control), densityControl(), resetButton()) : null,
      sound ? h('div', { class: 'panel sr-react' }, h('h3', {}, t('screen.react')),
        h('div', { class: 'sr-react-params' }, ...SCREEN_PARAMS.sound.map(control).filter(Boolean)),
        // o único aviso que fica: explica por que a tela "some" com Som do PC
        h('div', { class: 'dim', style: { marginTop: '6px' } }, t('screen.reactSoundOnly'))) : null,
      sound ? h('div', { class: 'panel sr-now' }, h('h3', {}, t('screen.soundNow')), meter, status, moodBox) : null,
      // calibração da emoção: sempre à vista com Som do PC (sem sanfona)
      sound ? h('div', { class: 'panel sr-calib' }, h('h3', {}, t('screen.calibTitle')),
        h('div', { class: 'dim', style: { fontSize: '12px', margin: '0 0 6px' } }, t('screen.calibHelp')),
        SCREEN_PARAMS.calib.map(control)) : null
    ].filter(Boolean));
    offNote.classList.toggle('hidden', isOn());
    devicesBtn.hidden = sound; // no modo Som o mixer cobre a prévia: não há o que contornar
    syncDevicesBtn();
    syncMixer(isOn() && sound);
    preview.refresh();
  }

  // prévia: a miniatura da captura em grade de pontos e, se pedido, o contorno de cada dispositivo. Com o mixer do
  // modo Som na frente, não desenha.
  const preview = createLedPreview(canvas, {
    getState: () => {
      const on = isOn() && !isSoundMode(pb.paramsFor(fx));
      return { on, frame: on ? runner.frame : null, regions: showDevices() ? deviceRegions() : null, showDevices: showDevices() };
    },
    hidden: () => !!stopMixer,
    density: density()
  });
  subs.push(() => preview.dispose());

  // mixer ligado (modo Som): cobre a prévia. Fora dele a prévia pede a miniatura ao efeito (wantFrames → full), que
  // assim é feita mesmo sem dispositivos; no modo Tela isso não monta nenhuma imagem grande.
  let stopMixer = null, releaseFrames = runner.wantFrames();
  function syncMixer(on) {
    if (on && !stopMixer) {
      stopMixer = createMixer(mixerLayer, () => {
        const snd = runner.frame?.sound;
        return snd ? { bands: snd.bands, peaks: snd.peaks, palette: snd.info?.palette, silent: snd.info?.silent ?? true } : null;
      });
      releaseFrames?.(); releaseFrames = null;
    } else if (!on && stopMixer) {
      stopMixer(); stopMixer = null;
      releaseFrames = runner.wantFrames();
    }
    mixerLayer.parentElement?.classList.toggle('mixer-on', !!stopMixer);
    explain.textContent = stopMixer ? t('screen.explainMixer') : '';
    explainBox.hidden = !stopMixer;
  }
  subs.push(() => { stopMixer?.(); releaseFrames?.(); });

  // o que o detector está ouvindo, para a pessoa saber se está funcionando
  const poll = setInterval(() => {
    if (document.hidden) return; // janela minimizada ou na bandeja: ninguém vê o painel
    const info = isOn() ? runner.frame?.reactInfo : null;
    if (!info || !meter.isConnected) return;
    meter.firstChild.style.width = `${Math.round((info.level || 0) * 100)}%`;
    const live = info.audio && info.palette && !info.silent;
    status.textContent = !info.audio ? t('screen.noAudio') : !live ? t('screen.waitingMusic') : '';
    status.classList.toggle('hidden', !!live);
    moodBox.classList.toggle('off', !live);
    if (info.palette) {
      // réguas fixas: só a bolinha anda
      vAxis.dot.style.left = `${Math.round((info.valence ?? 0.5) * 100)}%`;
      aAxis.dot.style.left = `${Math.round((info.agitation ?? 0.5) * 100)}%`;
      keyLine.textContent = t(info.key === 'major' ? 'screen.keyMajor' : info.key === 'minor' ? 'screen.keyMinor' : 'screen.keyUnknown');
      keyLine.dataset.key = info.key || '';
      info.palette.forEach((c, i) => { swatches.children[i].style.background = `rgb(${c.join(',')})`; });
      swatches.classList.toggle('beat', !!info.beat);
    }
  }, 150);

  subs.push(on('effect', renderSide));
  renderSide();
  return () => { clearInterval(poll); subs.forEach(u => u()); };
}
