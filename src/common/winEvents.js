'use strict';
// Eventos e janelas do Windows via koffi, sem PowerShell e sem conferência repetida (polling). Usado pelo processo do
// papel de parede (pausa atrás de tela cheia) e pelo principal (perfis por programa, 26.12.14).
// Os tipos do koffi (koffi.proto) têm nome global por processo: este módulo é o único que declara WinEventProc e
// EnumWindowsProc (EnumProc é exportado; desktop.js usa).
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const EnumProc = koffi.proto('bool __stdcall EnumWindowsProc(intptr hwnd, intptr lp)');
const WinEventProc = koffi.proto('void __stdcall WinEventProc(intptr hook, uint32 event, intptr hwnd, int32 idObject, int32 idChild, uint32 thread, uint32 time)');
const SetWinEventHook = user32.func('intptr __stdcall SetWinEventHook(uint32 min, uint32 max, intptr hmod, WinEventProc *proc, uint32 pid, uint32 tid, uint32 flags)');
const UnhookWinEvent = user32.func('bool __stdcall UnhookWinEvent(intptr hook)');
const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr h, _Out_ uint32_t *pid)');
const EnumWindows = user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr lp)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr h)');
const GetWindow = user32.func('intptr __stdcall GetWindow(intptr h, uint32 cmd)');
const GetWindowLongPtrW = user32.func('intptr __stdcall GetWindowLongPtrW(intptr h, int i)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr h, _Out_ uint16_t *buf, int max)');
const OpenProcess = kernel32.func('intptr __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr h)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr h, uint32 flags, _Out_ uint16_t *buf, _Inout_ uint32_t *size)');
const CreateEventW = kernel32.func('intptr __stdcall CreateEventW(intptr attrs, int manual, int initial, intptr name)');
const SetEvent = kernel32.func('bool __stdcall SetEvent(intptr h)');
const WaitForMultipleObjects = kernel32.func('uint32 __stdcall WaitForMultipleObjects(uint32 n, intptr *handles, int all, uint32 ms)');

const EVENT = { FOREGROUND: 0x0003, MINIMIZESTART: 0x0016, MINIMIZEEND: 0x0017, LOCATIONCHANGE: 0x800B };
const PROCESS_QUERY_LIMITED = 0x1000, SYNCHRONIZE = 0x00100000;

/**
 * Chama `fn` quando a janela em primeiro plano muda. Com `{ moves: true }`, também quando ela é minimizada/restaurada
 * ou muda de tamanho (o papel de parede precisa; os perfis não). O callback chega pelo laço de mensagens da própria
 * thread (gancho fora de contexto), então é seguro com o koffi. Devolve a função que desliga.
 */
function onForegroundChange(fn, { moves = true, delay = 30 } = {}) {
  let timer = null;
  const fire = () => { clearTimeout(timer); timer = setTimeout(fn, delay); }; // eventos vêm em rajada
  const cb = koffi.register((hook, event, hwnd, idObject) => {
    if (event === EVENT.LOCATIONCHANGE && (idObject !== 0 || hwnd !== GetForegroundWindow())) return; // só a própria janela da frente
    fire();
  }, koffi.pointer(WinEventProc));
  const SKIP_OWN = 0x2; // WINEVENT_OUTOFCONTEXT (0) | WINEVENT_SKIPOWNPROCESS
  const ranges = [[EVENT.FOREGROUND, EVENT.FOREGROUND]];
  if (moves) ranges.push([EVENT.MINIMIZESTART, EVENT.MINIMIZEEND], [EVENT.LOCATIONCHANGE, EVENT.LOCATIONCHANGE]);
  const hooks = ranges.map(([a, b]) => SetWinEventHook(a, b, 0, cb, 0, 0, SKIP_OWN)).filter(Boolean);
  return () => { clearTimeout(timer); hooks.forEach(x => UnhookWinEvent(x)); koffi.unregister(cb); };
}

function pidOfWindow(h) {
  if (!h) return 0;
  const pid = [0];
  GetWindowThreadProcessId(h, pid);
  return pid[0];
}

/** Caminho completo do .exe de um processo (~20 µs), ou null (processo protegido, já fechado). */
function exeOfPid(pid) {
  if (!pid) return null;
  const h = OpenProcess(PROCESS_QUERY_LIMITED, 0, pid);
  if (!h) return null;
  try {
    const buf = new Uint16Array(1024), size = [1024];
    return QueryFullProcessImageNameW(h, 0, buf, size) ? String.fromCharCode(...buf.subarray(0, size[0])) : null;
  } finally { CloseHandle(h); }
}

/** Programa da janela da frente: { pid, exe } (exe null se não der para ler). */
function foregroundProcess() {
  const pid = pidOfWindow(GetForegroundWindow());
  return { pid, exe: exeOfPid(pid) };
}

function windowText(h) {
  const buf = new Uint16Array(256);
  const n = GetWindowTextW(h, buf, 256);
  return String.fromCharCode(...buf.subarray(0, n));
}

/**
 * Janelas "de verdade" abertas agora (as que aparecem no Alt+Tab): visíveis, sem dono, com título e sem o estilo de
 * janela de ferramenta. Uma por programa: [{ pid, exe, title }]. `skipPid`: o próprio Alado.
 */
function openWindows({ skipPid = 0 } = {}) {
  const GW_OWNER = 4, GWL_EXSTYLE = -20, WS_EX_TOOLWINDOW = 0x80;
  const seen = new Map();
  EnumWindows(h => {
    if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) || (Number(GetWindowLongPtrW(h, GWL_EXSTYLE)) & WS_EX_TOOLWINDOW)) return true;
    const title = windowText(h).trim();
    if (!title) return true;
    const pid = pidOfWindow(h);
    if (!pid || pid === skipPid) return true;
    const exe = exeOfPid(pid);
    if (exe && !seen.has(exe.toLowerCase())) seen.set(exe.toLowerCase(), { pid, exe, title });
    return true;
  }, 0);
  return [...seen.values()];
}

/**
 * Vigia o fim de processos sem polling: uma espera do Windows (WaitForMultipleObjects) roda numa thread do libuv
 * (`.async` do koffi) com os processos vigiados + um evento que a acorda quando a lista muda. Nenhum callback vem de
 * thread estranha (RegisterWaitForSingleObject derrubou o processo nos testes da investigação 26.12.14).
 * Sem processo vigiado, nada fica esperando. Limite do Windows: 63 processos por espera.
 */
class ProcessWatcher {
  constructor() { this.watched = new Map(); this.waiting = false; this.wake = 0; this.toClose = []; }
  /** `onExit()` quando o processo `pid` terminar. Devolve false se não deu para abrir o processo (já fechou). */
  watch(pid, onExit) {
    if (this.watched.size >= 63) return false;
    const h = OpenProcess(SYNCHRONIZE, 0, pid);
    if (!h) return false;
    this.watched.set(h, { pid, onExit });
    this.kick();
    return true;
  }
  unwatch(pid) {
    for (const [h, w] of this.watched) if (w.pid === pid) { this.watched.delete(h); this.release(h); }
    this.kick();
  }
  clear() { for (const h of this.watched.keys()) this.release(h); this.watched.clear(); this.kick(); }
  // fechar um handle que a espera em curso está usando é comportamento indefinido no Windows: fecha quando ela voltar
  release(h) { if (this.waiting) this.toClose.push(h); else CloseHandle(h); }
  kick() {
    if (this.waiting) { SetEvent(this.wake); return; } // a espera em curso volta e recomeça com a lista nova
    if (!this.watched.size) return;
    if (!this.wake) this.wake = CreateEventW(0, 0, 0, 0); // auto-reset
    const hs = [this.wake, ...this.watched.keys()];
    this.waiting = true;
    WaitForMultipleObjects.async(hs.length, hs, 0, 0xFFFFFFFF, (err, r) => {
      this.waiting = false;
      this.toClose.splice(0).forEach(h => CloseHandle(h));
      const i = Number(r);
      if (!err && i > 0 && i < hs.length && this.watched.has(hs[i])) {
        const w = this.watched.get(hs[i]);
        this.watched.delete(hs[i]); CloseHandle(hs[i]);
        try { w.onExit(); } catch (e) { console.error('ProcessWatcher', e); }
      }
      // handle já fechado (unwatch durante a espera) devolve WAIT_FAILED: recomeça com a lista atual
      this.kick();
    });
  }
}

module.exports = { onForegroundChange, foregroundProcess, exeOfPid, openWindows, ProcessWatcher, EnumProc };
