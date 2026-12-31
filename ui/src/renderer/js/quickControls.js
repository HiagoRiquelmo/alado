// Controles rápidos: bandeja e atalhos globais chegam aqui como ações ('next', 'prev', 'pause',
// 'brightness:50', 'brightUp', 'brightDown', 'toggleOff'/'allOff').
//
// "Desligar tudo" apaga os LEDs sem fechar o app e sem mexer na configuração: o brilho geral vai a 0 só na memória
// (o config.json continua com o brilho de verdade) e o efeito pausa (não gasta CPU desenhando no escuro). Com o efeito
// pausado, o amostrador ainda recalcula as cores a cada 250 ms, então os LEDs apagam em menos de 1/4 s e o motor só
// recebe o preto uma vez. "Religar" devolve o brilho e o estado de pausa de antes. A marca `lightsOff` fica gravada:
// reiniciar o PC com tudo desligado continua desligado.
import { app, set, on, emit } from './state.js';
import * as pb from './playback.js';
import * as L from './layoutModel.js';

const lightsAreOff = () => !!app.store.lightsOff;

function applyOffInMemory() {
  L.setGlobalBrightness(0);          // só na memória
  pb.setPaused(true);
}

function setLightsOff(off) {
  if (off === lightsAreOff()) return;
  if (off) {
    set('lightsOff', { paused: !!app.store.canvasPaused, brightness: L.globalBrightness() }, { silent: true });
    applyOffInMemory();
  } else {
    const prev = app.store.lightsOff || {};
    set('lightsOff', null, { silent: true });
    const b = Number(prev.brightness);
    L.setGlobalBrightness(Number.isFinite(b) && b > 0 ? b : 100, { persist: true });
    pb.setPaused(!!prev.paused);
  }
  emit('lightsOff', off);
  reportTray();
}

/** Brilho geral (5–125). Com tudo desligado, mudar o brilho religa (é o que a pessoa espera ao apertar "brilho +"). */
function setBrightness(v) {
  v = Math.max(5, Math.min(L.MAX_BRIGHTNESS, Math.round(v)));
  if (lightsAreOff()) setLightsOff(false);
  L.setGlobalBrightness(v, { persist: true });
  reportTray();
}

/** Pausar/continuar pelo botão da tela. Com tudo desligado, "continuar" religa os LEDs. */
export function togglePause() {
  if (!lightsAreOff()) return pb.setPaused(!app.store.canvasPaused);
  setLightsOff(false);
  pb.setPaused(false);
}

function handleAction(a) {
  if (a === 'toggleOff' || a === 'allOff') return setLightsOff(!lightsAreOff());
  if (a.startsWith('brightness:')) return setBrightness(Number(a.slice(11)));
  // com tudo desligado, o brilho de referência é o de antes de desligar (o da memória está em 0)
  const base = lightsAreOff() ? Number(app.store.lightsOff.brightness) || 100 : L.globalBrightness();
  if (a === 'brightUp') return setBrightness(base + 10);
  if (a === 'brightDown') return setBrightness(base - 10);
  if (lightsAreOff()) return; // próximo/anterior/pausar com tudo apagado: não faz nada (religa só por "Religar" ou brilho)
  if (a === 'next') pb.next();
  else if (a === 'prev') pb.previous();
  else if (a === 'pause') pb.setPaused(!app.store.canvasPaused);
  reportTray();
}

// o menu da bandeja só é refeito no principal quando este estado muda (lá também há comparação)
let lastTray = '';
function reportTray() {
  const s = { paused: !!app.store.canvasPaused, off: lightsAreOff(), brightness: lightsAreOff() ? Number(app.store.lightsOff.brightness) || 0 : L.globalBrightness() };
  const key = JSON.stringify(s);
  if (key === lastTray) return;
  lastTray = key;
  window.api.tray.setState(s);
}

/** Na abertura: reaplica o "desligado" (se ficou assim) e liga a bandeja/atalhos às ações. */
export function startQuickControls() {
  if (lightsAreOff()) applyOffInMemory();
  window.api.onTray(handleAction);
  on('paused', reportTray);
  on('store', path => {
    if (path !== 'globalBrightness') return;
    // brilho mexido na tela (controle da Iluminação) com tudo desligado: vale como "Religar", sem perder o brilho escolhido
    if (lightsAreOff() && L.globalBrightness() > 0) {
      const prev = app.store.lightsOff || {};
      set('lightsOff', null, { silent: true });
      pb.setPaused(!!prev.paused);
      emit('lightsOff', false);
    }
    reportTray();
  });
  reportTray();
}
