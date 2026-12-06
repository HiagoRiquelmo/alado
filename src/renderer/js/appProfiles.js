// Perfis por programa (26.12.14), lado da janela: o principal (src/main/appProfiles.js) avisa qual perfil vale agora;
// aqui o efeito é trocado e, quando o último perfil sai, volta EXATAMENTE o que tocava antes: o efeito, os ajustes
// dele (um preset aplicado pelo perfil sobrescreve os ajustes guardados) e a troca automática/playlist, que fica
// pausada enquanto houver perfil ativo. O "antes" fica gravado (profiles.saved): app fechado no meio de um perfil
// restaura na próxima abertura.
import { app, set, emit, effectById } from './state.js';
import * as pb from './playback.js';
import { h, modal, toast, moreButton, confirmDialog, icon as ico } from './ui.js';
import { t, fxName } from './i18n.js';

let active = null; // perfil que vale agora (ou null)
let applying = Promise.resolve();
const icons = new Map(); // exe -> dataURL (o principal lê do Windows uma vez por sessão)

const profileList = () => app.store.profiles?.list || [];
const saved = () => app.store.profiles?.saved || null;
const clone = v => (v == null ? null : JSON.parse(JSON.stringify(v)));
// ids de efeito têm "." (".html") e o caminho do store usa "." como separador: grava o objeto inteiro
const saveParams = () => set('effectParams', app.store.effectParams, { silent: true });

function saveList(list) {
  set('profiles', { ...(app.store.profiles || {}), list }, { silent: true });
  emit('profiles');
}

async function enter(p) {
  const fx = effectById(p.effect);
  if (!fx) { toast(t('profiles.effectGone', { name: p.name }), 'err'); return; }
  let s = saved();
  if (!s) s = { effect: app.store.activeEffect, timer: { ...app.store.timer }, params: {} };
  // ajustes do efeito do perfil como estavam antes de qualquer perfil (só na primeira vez que ele é tocado)
  if (!(p.effect in s.params)) s.params[p.effect] = clone(app.store.effectParams[p.effect]);
  set('profiles.saved', s, { silent: true });
  if (app.store.timer.active) pb.stopTimer(); // troca automática pausada enquanto o perfil vale
  await pb.applyEffect(p.effect, { keepTimer: true });
  if (p.preset && pb.presetsFor(fx)[p.preset]) pb.applyPreset(fx, p.preset);
  toast(t('profiles.entered', { name: p.name, effect: fxName(fx) }));
}

async function leave() {
  const s = saved();
  if (!s) return;
  for (const [id, params] of Object.entries(s.params || {})) {
    if (params == null) delete app.store.effectParams[id]; else app.store.effectParams[id] = params;
  }
  saveParams();
  set('profiles.saved', null, { silent: true });
  const fx = effectById(s.effect) || pb.fallbackEffect();
  if (fx) await pb.applyEffect(fx.id, { keepTimer: true });
  if (s.timer?.active) pb.startTimer(s.timer.intervalSec, s.timer.playlistId);
  else if (s.timer) { set('timer', { ...app.store.timer, ...s.timer, active: false }); emit('timer'); }
}

function onActive(p) {
  active = p || null;
  emit('profiles');
  // uma troca de cada vez, na ordem em que chegaram (abrir e fechar um jogo rápido não embaralha o "antes")
  applying = applying.then(() => (active ? enter(active) : leave())).catch(e => console.error('Perfis por programa', e));
}

/** Na abertura (depois do efeito inicial): passa a seguir o principal e já aplica o perfil que vale agora. */
export async function startAppProfiles() {
  window.api.profiles.onActive(onActive);
  const cur = await window.api.profiles.current();
  if (cur) onActive(cur);
  else if (saved()) onActive(null); // fechou com um perfil ativo e o programa não está mais aberto: volta o de antes
}

async function iconFor(exe) {
  if (!icons.has(exe)) icons.set(exe, window.api.profiles.icon(exe).catch(() => null));
  return icons.get(exe);
}
function iconEl(exe, src) {
  const img = h('img', { class: 'prof-icon', alt: '', width: 24, height: 24 });
  if (src) img.src = src; else iconFor(exe).then(u => { if (u) img.src = u; });
  return img;
}

/** "Adicionar programa": janelas abertas agora (nome e ícone) ou um .exe escolhido. Devolve { exe, name, icon } ou null. */
async function pickProgram() {
  const list = h('div', { class: 'prof-pick' }, h('div', { class: 'dim' }, t('profiles.loadingWindows')));
  let dlg = null;
  const fromFile = async () => { const r = await window.api.profiles.pickExe(); if (r) dlg.close(r); };
  dlg = modal(t('profiles.addTitle'), h('div', { class: 'col', style: { width: '520px' } },
    h('div', { class: 'dim' }, t('profiles.addHint')), list),
    [{ label: t('profiles.pickExe'), value: () => { fromFile(); return undefined; } }, { label: t('common.cancel'), value: () => null }]);
  window.api.profiles.windows().then(wins => {
    if (!wins.length) { list.replaceChildren(h('div', { class: 'dim' }, t('profiles.noWindows'))); return; }
    list.replaceChildren(...wins.map(w => h('button', { class: 'prof-pick-row', onclick: () => dlg.close(w) },
      iconEl(w.exe, w.icon), h('span', { class: 'grow' }, h('b', {}, w.name), h('span', { class: 'dim prof-title' }, w.title)))));
  }).catch(() => list.replaceChildren(h('div', { class: 'dim' }, t('profiles.noWindows'))));
  return (await dlg) || null;
}

/** Janela de editar um perfil (efeito, preset opcional, regra). Devolve o perfil ou null. */
async function editProfile(p) {
  const effects = [...app.effects].sort((a, b) => fxName(a).localeCompare(fxName(b)));
  let effect = effectById(p.effect) ? p.effect : (app.store.activeEffect || effects[0]?.id);
  let preset = p.preset || '';
  let rule = p.rule || 'open';
  const presetSel = h('select', { class: 'input', 'aria-label': t('profiles.preset') });
  const drawPresets = () => {
    const fx = effectById(effect);
    const names = fx ? Object.keys(pb.presetsFor(fx)) : [];
    if (!names.includes(preset)) preset = '';
    presetSel.replaceChildren(h('option', { value: '' }, t('profiles.noPreset')), ...names.map(n => h('option', { value: n, selected: n === preset }, n)));
    presetSel.disabled = !names.length;
  };
  presetSel.onchange = e => { preset = e.target.value; };
  const effectSel = h('select', { class: 'input', 'aria-label': t('profiles.effect'), onchange: e => { effect = e.target.value; drawPresets(); } },
    effects.map(e => h('option', { value: e.id, selected: e.id === effect }, fxName(e))));
  drawPresets();
  const ruleOpt = (v) => h('label', { class: 'row prof-rule' },
    h('input', { type: 'radio', name: 'prof-rule', value: v, checked: rule === v, onchange: () => { rule = v; } }),
    h('span', { class: 'grow' }, h('b', {}, t(`profiles.rule.${v}`)), h('div', { class: 'dim' }, t(`profiles.rule.${v}Hint`))));
  const ok = await modal(t('profiles.editTitle', { name: p.name }), h('div', { class: 'col', style: { width: '480px', gap: '12px' } },
    h('div', { class: 'row' }, iconEl(p.exe), h('div', { class: 'grow' }, h('b', {}, p.name), h('div', { class: 'dim prof-title' }, p.exe))),
    h('div', { class: 'param' }, h('label', {}, t('profiles.effect')), effectSel),
    h('div', { class: 'param' }, h('label', {}, t('profiles.preset')), presetSel),
    h('div', { class: 'col', role: 'radiogroup', 'aria-label': t('profiles.ruleLabel') }, ruleOpt('open'), ruleOpt('focus'))),
    [{ label: t('common.cancel'), value: () => false }, { label: t('common.save'), primary: true, value: () => true }]);
  if (!ok || !effect) return null;
  return { ...p, effect, preset: preset || null, rule };
}

async function addProfile() {
  const prog = await pickProgram();
  if (!prog) return;
  const list = profileList();
  const same = list.find(x => x.exe.toLowerCase() === prog.exe.toLowerCase());
  if (same) { toast(t('profiles.already', { name: same.name })); return; }
  if (prog.icon) icons.set(prog.exe, Promise.resolve(prog.icon));
  const p = await editProfile({ id: 'p' + Date.now().toString(36), exe: prog.exe, name: prog.name, rule: 'open', effect: app.store.activeEffect, preset: null });
  if (p) saveList([...profileList(), p]);
}

/** Painel "Perfis por programa" da Iluminação (modo Efeito). */
export function profilesPanel() {
  const body = h('div', { class: 'col prof-list' });
  const panel = h('div', { class: 'panel prof-panel' },
    h('div', { class: 'panel-head' }, h('h3', {}, t('profiles.title')),
      h('button', { class: 'btn sm', title: t('profiles.addTitle'), onclick: addProfile }, ico('plus'), t('profiles.add'))),
    body);
  const draw = () => {
    const list = profileList();
    if (!list.length) { body.replaceChildren(h('div', { class: 'dim' }, t('profiles.empty'))); return; }
    body.replaceChildren(...list.map(p => {
      const fx = effectById(p.effect);
      const on = active?.id === p.id;
      const info = [fx ? fxName(fx) : t('profiles.effectMissing'), p.preset, t(`profiles.rule.${p.rule}Short`)].filter(Boolean).join(' · ');
      return h('div', { class: `prof-row ${on ? 'on' : ''}` }, iconEl(p.exe),
        h('div', { class: 'grow' }, h('div', { class: 'prof-name' }, p.name, on ? h('span', { class: 'chip prof-chip' }, t('profiles.activeNow')) : null),
          h('div', { class: 'dim' }, info)),
        moreButton(() => [
          { label: t('profiles.edit'), action: async () => { const n = await editProfile(p); if (n) saveList(profileList().map(x => (x.id === p.id ? n : x))); } },
          '-',
          { label: t('profiles.remove'), action: async () => {
            if (!await confirmDialog(t('profiles.remove'), t('profiles.removeText', { name: p.name }), t('common.remove'), true)) return;
            saveList(profileList().filter(x => x.id !== p.id));
          } }], { cls: 'btn icon ghost', alignRight: true }));
    }));
  };
  draw();
  return { el: panel, draw };
}
