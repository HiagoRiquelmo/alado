// Ajustes → Atalhos de teclado (26.12.14). Desligados por padrão. Quem registra é o principal (globalShortcut =
// RegisterHotKey do Windows, sem polling); aqui só se escolhe a combinação e se mostra o resultado do registro:
// "em uso" quando outro programa já tem a combinação.
import { app, set } from './state.js';
import { h, switchEl } from './ui.js';
import { t } from './i18n.js';

const ACTIONS = ['next', 'prev', 'brightUp', 'brightDown', 'allOff'];
const DEFAULT_KEYS = { next: 'Control+Alt+Right', prev: 'Control+Alt+Left', brightUp: 'Control+Alt+Up', brightDown: 'Control+Alt+Down', allOff: 'Control+Alt+End' };
const ARROWS = { Right: '→', Left: '←', Up: '↑', Down: '↓' };

/** Combinação no formato do Electron ("Control+Alt+Right") → texto para a tela ("Ctrl + Alt + →"). */
function prettyKeys(acc) {
  if (!acc) return t('shortcuts.none');
  return acc.split('+').map(k => ({ Control: 'Ctrl', Super: 'Win' })[k] || ARROWS[k] || k).join(' + ');
}

const KEY_NAMES = { ArrowRight: 'Right', ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down', ' ': 'Space', PageUp: 'PageUp', PageDown: 'PageDown',
  Home: 'Home', End: 'End', Insert: 'Insert', Delete: 'Delete', Enter: 'Enter', Tab: 'Tab' };
/** Tecla pressionada → acelerador do Electron, ou null (só modificador, ou sem Ctrl/Alt/Win: tecla solta roubaria a digitação). */
function accelFrom(e) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return null;
  let key = KEY_NAMES[e.key] || null;
  if (!key && /^F([1-9]|1\d|2[0-4])$/.test(e.key)) key = e.key;
  if (!key && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  if (!key && /^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (!key && /^Numpad\d$/.test(e.code)) key = 'num' + e.code.slice(6);
  if (!key) return null;
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  if (!mods.some(m => m !== 'Shift') && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join('+');
}

export function shortcutsSection() {
  const cfg = () => app.store.shortcuts || { enabled: false, keys: { ...DEFAULT_KEYS } };
  const save = next => set('shortcuts', next, { silent: true }); // o principal registra de novo ao gravar
  let status = {};
  const rows = h('div', { class: 'col', style: { gap: '8px' } });
  const draw = () => {
    const c = cfg();
    rows.replaceChildren(...ACTIONS.map(a => {
      const key = c.keys?.[a] || '';
      const st = c.enabled ? status[a] : null;
      const stEl = h('span', { class: `sc-status ${st === 'ok' ? 'ok' : st && st !== 'none' ? 'err' : ''}` },
        st && st !== 'none' ? t(`shortcuts.status.${st}`) : '');
      const btn = h('button', { class: 'btn sm sc-key', disabled: !c.enabled, title: t('shortcuts.changeHint') }, prettyKeys(key));
      btn.onclick = () => capture(btn, a);
      return h('div', { class: 'row' }, h('span', { class: 'grow' }, t(`shortcuts.action.${a}`)), stEl, btn);
    }));
  };
  // grava a próxima combinação: Esc cancela, Backspace/Delete apaga
  function capture(btn, action) {
    btn.textContent = t('shortcuts.pressKeys');
    btn.classList.add('capturing');
    window.api.shortcuts.suspend(true);
    const done = acc => {
      document.removeEventListener('keydown', onKey, true);
      btn.removeEventListener('blur', cancel);
      btn.classList.remove('capturing');
      window.api.shortcuts.suspend(false);
      if (acc !== undefined) { const c = cfg(); save({ ...c, keys: { ...c.keys, [action]: acc } }); }
      draw();
    };
    const cancel = () => done(undefined);
    const onKey = e => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') return done(undefined);
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey) return done('');
      const acc = accelFrom(e);
      if (acc) done(acc);
    };
    document.addEventListener('keydown', onKey, true);
    btn.addEventListener('blur', cancel);
  }
  const off = window.api.shortcuts.onStatus(s => { status = s || {}; draw(); });
  window.api.shortcuts.status().then(s => { status = s || {}; draw(); });
  draw();
  const el = h('div', { class: 'panel col' },
    h('h3', {}, t('shortcuts.title')),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', {}, t('shortcuts.enable')), h('div', { class: 'dim' }, t('shortcuts.enableHint'))),
      switchEl(!!cfg().enabled, v => { save({ ...cfg(), enabled: v }); draw(); })),
    rows,
    h('div', { class: 'row' }, h('span', { class: 'grow dim' }, t('shortcuts.conflictHint')),
      h('button', { class: 'btn sm ghost', onclick: () => { save({ ...cfg(), keys: { ...DEFAULT_KEYS } }); draw(); } }, t('shortcuts.reset'))));
  return { el, dispose: off };
}
