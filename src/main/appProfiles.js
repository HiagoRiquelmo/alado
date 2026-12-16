'use strict';
// Perfis por programa: "abriu o jogo X, toca o efeito Y; fechou, volta o que estava".
// Este módulo só decide QUAL perfil vale agora e avisa (onChange); quem troca o efeito e guarda/restaura o anterior é
// a janela (src/renderer/js/appProfiles.js), que é onde o efeito roda.
//
// Leve de propósito (docs/investigacao-26.12.14.md):
// - nenhum perfil cadastrado: nada roda (sem gancho, sem foto de processos, sem espera);
// - troca de janela da frente: evento do Windows (SetWinEventHook), não conferência repetida;
// - programa da janela: QueryFullProcessImageNameW (~20 µs), sem PowerShell;
// - programa fechou: espera do Windows pelo fim do processo (ProcessWatcher), sem polling;
// - "enquanto estiver aberto": uma foto da lista de processos (~5 ms) na partida, ao mudar os perfis e a cada troca de
//   janela da frente. Um programa que abre escondido e nunca vai para a frente só é visto na próxima troca de janela.
const path = require('path');
const { processList } = require('../common/winsys');

const norm = p => String(p || '').toLowerCase();
const baseName = p => path.basename(norm(p)).replace(/\.exe$/, '');

class AppProfiles {
  /**
   * getList(): perfis gravados [{ id, exe, name, rule: 'open'|'focus', effect, preset }]
   * onChange(perfil | null): o perfil que vale agora mudou
   */
  constructor({ getList, onChange }) {
    this.getList = getList;
    this.onChange = onChange;
    this.active = []; // [{ id, pid, open }], na ordem em que entraram: vale o último
    this.top = null;
    this.unhook = null;
    this.watcher = null;
    this.win = null; // módulo winEvents (koffi), carregado só quando houver perfil
    this.timer = null;
  }

  /** A lista de perfis mudou (ou o app abriu): liga/desliga o que for preciso e reavalia. */
  refresh() {
    const list = this.valid();
    if (!list.length) return this.teardown();
    try {
      this.win ||= require('../common/winEvents');
      this.watcher ||= new this.win.ProcessWatcher();
      // só a troca de janela da frente (sem minimizar/mover: os perfis não precisam)
      this.unhook ||= this.win.onForegroundChange(() => this.evaluate(), { moves: false, delay: 120 });
    } catch (e) { console.error('Perfis por programa: eventos do Windows indisponíveis', e); return; }
    this.evaluate();
  }

  valid() {
    return (this.getList() || []).filter(p => p && p.id && p.exe && p.effect && (p.rule === 'open' || p.rule === 'focus'));
  }

  /** Programas da lista "enquanto estiver aberto" rodando agora: Map(id do perfil → pid). */
  running(openProfiles) {
    const out = new Map();
    if (!openProfiles.length) return out;
    const procs = processList();
    for (const p of openProfiles) {
      const want = norm(p.exe), name = baseName(p.exe);
      // o nome do processo filtra (barato); o caminho completo confirma (dois programas com o mesmo nome de .exe)
      const hit = procs.find(x => x.name === name && norm(this.win.exeOfPid(x.pid)) === want);
      if (hit) out.set(p.id, hit.pid);
    }
    return out;
  }

  evaluate() {
    if (!this.win) return;
    const list = this.valid();
    const fg = this.win.foregroundProcess();
    const fgExe = norm(fg.exe);
    const running = this.running(list.filter(p => p.rule === 'open'));
    const wanted = new Map(); // id → pid
    for (const p of list) {
      if (p.rule === 'focus' && fgExe && norm(p.exe) === fgExe) wanted.set(p.id, fg.pid);
      if (p.rule === 'open' && running.has(p.id)) wanted.set(p.id, running.get(p.id));
    }
    // sai quem não vale mais; quem continua mantém o lugar na pilha
    const left = this.active.filter(a => wanted.get(a.id) !== a.pid);
    this.active = this.active.filter(a => wanted.get(a.id) === a.pid);
    for (const a of left) if (a.open && !this.active.some(b => b.open && b.pid === a.pid)) this.watcher.unwatch(a.pid);
    // entra quem é novo (o da janela da frente por último: é o que a pessoa acabou de abrir)
    const fresh = [...wanted].filter(([id]) => !this.active.some(a => a.id === id))
      .sort(([, a], [, b]) => (a === fg.pid) - (b === fg.pid));
    for (const [id, pid] of fresh) {
      const p = list.find(x => x.id === id);
      // "aberto": espera o processo terminar (o perfil sai na hora, mesmo sem trocar de janela)
      if (p.rule === 'open' && !this.watcher.watch(pid, () => this.soon())) continue; // já fechou
      this.active.push({ id, pid, open: p.rule === 'open' });
    }
    const topId = this.active.length ? this.active[this.active.length - 1].id : null;
    const top = topId ? list.find(p => p.id === topId) : null;
    const key = top ? JSON.stringify(top) : null;
    if (key !== this.topKey) { this.topKey = key; this.top = top; this.onChange(top); }
  }

  // um processo fechou: reavalia logo (outro com o mesmo programa pode continuar aberto)
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.evaluate(), 50); }

  /** Perfil que vale agora (ou null). */
  current() { return this.top; }

  teardown() {
    clearTimeout(this.timer);
    this.unhook?.(); this.unhook = null;
    this.watcher?.clear();
    this.active = [];
    if (this.topKey !== null && this.topKey !== undefined) { this.topKey = null; this.top = null; this.onChange(null); }
    this.topKey = null;
  }
}

module.exports = { AppProfiles };
