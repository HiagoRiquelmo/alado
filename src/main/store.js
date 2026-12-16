'use strict';
// Persistência simples em JSON (userData/config.json) com gravação atrasada.
const fs = require('fs');
const path = require('path');
const { DEFAULT_LANG } = require('../common/i18n');
const { DEFAULT_TRANSFORM } = require('../common/transform.mjs');

const DEFAULTS = () => ({
  globalBrightness: 100,
  activeEffect: 'builtin:Basicos/Cor Solida.html',
  canvasPaused: false,
  effectParams: {},      // { [effectId]: { prop: value } }
  effectSpeed: {},       // { [effectId]: % } velocidade geral da animação (100 = normal)
  presets: {},           // { [effectId]: { [presetName]: { prop: value } } }
  favorites: [],         // [effectId]
  playlists: [],         // [{ id, name, effects: [effectId] }]
  timer: { intervalSec: 300, active: false, shuffle: false, playlistId: null },
  layouts: {
    current: 'Padrão',
    list: { 'Padrão': { brightness: 100, items: {} } }
  },
  devices: {},           // { [deviceId]: { enabled, alias, brightness, params, tuning, painting, channels } }
  ui: { showLeds: true, showGrid: true, view: 'lighting', lightingTab: 'effects', effectsTab: 'discover', theme: 'preto', themeFollow: false, layoutCollapsed: [], showVerse: true }, // theme: preto | branco; themeFollow: segue o Windows; showVerse: versículo na barra lateral
  // o app fica na bandeja controlando os LEDs: começa junto com o Windows por padrão
  app: { startWithWindows: true, closeToTray: true, gpu: false, language: DEFAULT_LANG }, // language: pt-BR | en | es
  ram: { enabled: false },
  exploreSources: [],
  featured: {}, // "Em destaque" do Descobrir: { boot, key } (main.js, pickFeatured)
  pluginFolders: [],
  componentFolders: [],
  effectFolders: [],
  starterIds: {}, // { 'wallpaper/arquivo.mp4': { id, size, mtime } } — conteúdo da mídia que vem com o app (starterMedia.js)
  starterRemoved: [], // mídia que vem com o app que a pessoa excluiu ("Excluir do app"): chaves como em starterIds
  // perfis por programa: list = [{ id, exe, name, rule: 'open'|'focus', effect, preset }]; saved = o que tocava
  // antes do primeiro perfil entrar (a janela restaura quando o último sai): { effect, timer, params }
  profiles: { list: [], saved: null },
  // atalhos globais (Ajustes): desligados por padrão; teclas no formato de acelerador do Electron
  shortcuts: { enabled: false, keys: { next: 'Control+Alt+Right', prev: 'Control+Alt+Left', brightUp: 'Control+Alt+Up', brightDown: 'Control+Alt+Down', allOff: 'Control+Alt+End' } },
  lightsOff: null, // "Desligar tudo" ligado: { paused } (estado de pausa de antes, para "Religar")
  virtualDevices: false,
  wled: [], // controladoras de fita na rede: [{ host, name, ledCount }]
  screenPrevEffect: null, // efeito que tocava antes de ligar o Ambiente da Tela (volta a ele ao desligar)
  // papel de parede animado: o arquivo (dentro da biblioteca, src/main/library.js) que está na área de trabalho
  // transform: ajuste da imagem feito na prévia (esticar, girar, mover — regra em src/common/transform.mjs)
  wallpaper: { enabled: false, file: null, fit: 'cover', pauseFullscreen: true, pauseMaximized: false, transform: { ...DEFAULT_TRANSFORM } },
  cooler: { enabled: true, image: null, brightness: 100, fit: 'cover', transform: { ...DEFAULT_TRANSFORM } } // tela do watercooler (image: arquivo da biblioteca)
});

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);

/** Padrões + o que estava gravado. Valor de tipo diferente do padrão (arquivo editado à mão, por exemplo uma lista que
 *  virou null) fica de fora: o resto do app conta com o tipo. Padrão null aceita qualquer coisa. */
function deepMerge(base, extra) {
  if (extra === undefined) return base;
  if (base === null) return extra;
  if (Array.isArray(base)) return Array.isArray(extra) ? extra : base;
  if (typeof base !== 'object') return typeof extra === typeof base ? extra : base;
  if (!isObject(extra)) return base;
  const out = { ...base };
  for (const k of Object.keys(extra)) out[k] = k in base ? deepMerge(base[k], extra[k]) : extra[k];
  return out;
}

/** Arquivo em uso por um instante (antivírus, cópia de segurança) não é arquivo estragado: tenta de novo por ~3 s. */
function readConfig(file) {
  for (let tries = 0; ; tries++) {
    try { return fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (tries >= 60 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = DEFAULTS();
    try {
      const saved = fs.existsSync(this.file) ? JSON.parse(readConfig(this.file)) : {};
      this.data = deepMerge(DEFAULTS(), saved);
      // o layout "Padrão" só existe para quem não tem nenhum: excluído pela pessoa, não volta ao reabrir o app
      const list = this.data.layouts.list;
      if (Object.keys(list).length > 1 && !saved.layouts.list['Padrão']) delete list['Padrão'];
    } catch (e) {
      this.unread = true;
      try { this.keepUnread(); } catch {}
      console.error('Falha ao ler config, usando padrões:', e.message);
    }
    this.timer = null;
  }

  get(keyPath) {
    if (!keyPath) return this.data;
    return keyPath.split('.').reduce((o, k) => (o == null ? undefined : o[k]), this.data);
  }

  set(keyPath, value) {
    const keys = keyPath.split('.');
    let o = this.data;
    for (let i = 0; i < keys.length - 1; i++) {
      if (o[keys[i]] == null || typeof o[keys[i]] !== 'object') o[keys[i]] = {};
      o = o[keys[i]];
    }
    if (value === undefined) delete o[keys[keys.length - 1]];
    else o[keys[keys.length - 1]] = value;
    this.scheduleSave();
  }

  scheduleSave() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      // disco cheio ou arquivo em uso: os ajustes continuam na memória e a gravação é tentada de novo
      try { this.saveNow(); } catch (e) { console.error('Falha ao salvar a configuração:', e.message); this.timer = setTimeout(() => this.scheduleSave(), 5000); }
    }, 400);
  }

  /** O que não deu para ler é guardado antes de ser substituído. Ainda em uso: lança, e a gravação fica para depois. */
  keepUnread() {
    if (!this.unread) return;
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.corrompido');
    this.unread = false;
  }

  saveNow() {
    clearTimeout(this.timer);
    const tmp = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.keepUnread();
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
