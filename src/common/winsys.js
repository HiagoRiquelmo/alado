'use strict';
// Consultas ao Windows. Rápidas, sem PowerShell (cada PowerShell custava 200–700 ms e um núcleo de CPU; a tela de
// Dispositivos chegava a esperar 1 s por três deles): registro pelo reg.exe, processos pela API, tarefas agendadas
// pelo schtasks. PowerShell só para o que não tem outro caminho (pedir elevação, registrar tarefa, estado do USB).
// Nada aqui lança erro.
const { execFile } = require('child_process');

const run = (exe, args, timeout = 5000) => new Promise(resolve =>
  execFile(exe, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (e, out) => resolve(e ? '' : String(out))));

/** Devolve { ok, out, err }. */
function powershell(cmd, { timeout = 60000 } = {}) {
  return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout },
    (err, out, errOut) => resolve({ ok: !err, out: String(out || '').trim(), err: String(errOut || err?.message || '').trim() })));
}
const psQuote = s => `'${String(s).replace(/'/g, "''")}'`;

/**
 * Abre um programa com permissão de administrador (o Windows mostra a confirmação do UAC) direto pela API
 * (ShellExecuteW "runas"), sem PowerShell no meio — o PowerShell elevado aparecia como uma janela de terminal
 * piscando (visto na instalação). Não espera o programa terminar. Devolve { ok, error? }; error 'cancelled' quando
 * a pessoa recusa.
 */
let shell32 = null;
function elevate(exe, args = []) {
  try {
    if (!shell32) {
      const koffi = require('koffi');
      const lib = koffi.load('shell32.dll');
      shell32 = lib.func('intptr __stdcall ShellExecuteW(void *hwnd, str16 verb, str16 file, str16 params, str16 dir, int show)');
    }
    const params = args.map(a => `"${String(a).replace(/"/g, '\\"')}"`).join(' ');
    const r = Number(shell32(null, 'runas', exe, params, null, 0)); // 0 = SW_HIDE (o auxiliar não tem janela)
    if (r > 32) return { ok: true };
    return { ok: false, error: r === 5 ? 'cancelled' : `ShellExecute ${r}` }; // 5 = acesso negado (UAC recusado)
  } catch (e) { return { ok: false, error: e.message }; }
}

/** schtasks.exe direto (sem o módulo ScheduledTasks/CIM do PowerShell, que em alguns Windows responde
 *  "The parameter is incorrect" e deixa a tarefa num estado que o próprio usuário não consegue iniciar). */
function schtasks(args, timeout = 15000) {
  return new Promise(resolve => execFile('schtasks.exe', args, { windowsHide: true, timeout },
    (err, out, errOut) => resolve({ ok: !err, out: String(out || '').trim(), err: String(errOut || err?.message || '').trim() })));
}

/** Saída crua de "reg query" (vazia se a chave não existir). */
const regQuery = args => run('reg.exe', ['query', ...args]);

/** Um valor do registro (REG_SZ/REG_DWORD…) como texto, ou null. */
async function regValue(key, name) {
  const out = await regQuery([key, '/v', name]);
  const m = out.match(new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+REG_\\w+\\s+(.*)$`, 'mi'));
  return m ? m[1].trim() : null;
}

// Lista de processos direto do Windows (CreateToolhelp32Snapshot, ~1 ms) — o tasklist levava ~300 ms. Se o koffi
// não estiver disponível, cai para o tasklist. Compartilhada por quem pergunta ao mesmo tempo, no máximo uma a cada 2 s.
let snap = null;
function snapshotNames() {
  if (snap === false) return null;
  try {
    if (!snap) {
      const koffi = require('koffi');
      const k = koffi.load('kernel32.dll');
      snap = {
        create: k.func('intptr __stdcall CreateToolhelp32Snapshot(uint32 flags, uint32 pid)'),
        first: k.func('bool __stdcall Process32FirstW(intptr h, _Inout_ uint8_t *entry)'),
        next: k.func('bool __stdcall Process32NextW(intptr h, _Inout_ uint8_t *entry)'),
        close: k.func('bool __stdcall CloseHandle(intptr h)')
      };
    }
    const list = processEntries();
    return list && [...new Set(list.map(p => p.name))];
  } catch { snap = false; return null; }
}
/** [{ pid, name }] (nome sem ".exe", minúsculas) pela foto do Windows, ou null. */
function processEntries() {
  const h = snap.create(0x2, 0); // TH32CS_SNAPPROCESS
  if (!h || h === -1) return null;
  const SIZE = 568, entry = Buffer.alloc(SIZE), out = []; // PROCESSENTRY32W (x64): pid no byte 8, nome em UTF-16 a partir do 44
  entry.writeUInt32LE(SIZE, 0);
  for (let ok = snap.first(h, entry); ok; ok = snap.next(h, entry)) {
    const raw = entry.subarray(44, 44 + 520).toString('utf16le');
    out.push({ pid: entry.readUInt32LE(8), name: raw.slice(0, raw.indexOf('\0') >>> 0).replace(/\.exe$/i, '').toLowerCase() });
  }
  snap.close(h);
  return out;
}
/** Processos em execução com o PID (26.12.14, perfis por programa): [{ pid, name }], ou [] sem koffi. Sem cache. */
function processList() {
  if (snap === false || (!snap && snapshotNames() === null)) return [];
  try { return processEntries() || []; } catch { return []; }
}
/** Árvore de processos (pid → pai) pela mesma foto do Windows. null se o koffi não estiver disponível. */
function processParents() {
  if (snap === false || (!snap && snapshotNames() === null)) return null;
  const h = snap.create(0x2, 0);
  if (!h || h === -1) return null;
  const SIZE = 568, entry = Buffer.alloc(SIZE), parents = new Map(); // PROCESSENTRY32W (x64): pid no byte 8, pai no 32
  entry.writeUInt32LE(SIZE, 0);
  for (let ok = snap.first(h, entry); ok; ok = snap.next(h, entry)) parents.set(entry.readUInt32LE(8), entry.readUInt32LE(32));
  snap.close(h);
  return parents;
}

// Memória por processo como o Gerenciador de Tarefas mostra na coluna "Memória": conjunto de trabalho privado
// (PrivateWorkingSetSize de PROCESS_MEMORY_COUNTERS_EX2, o mesmo número que o scripts/measure.ps1 lê pelo contador
// WorkingSetPrivate) — direto da API, sem abrir um PowerShell a cada medição.
let memApi = null;
function loadMemApi() {
  if (memApi === null) {
    try {
      const koffi = require('koffi');
      const k = koffi.load('kernel32.dll');
      memApi = {
        open: k.func('intptr __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)'),
        info: k.func('bool __stdcall K32GetProcessMemoryInfo(intptr h, _Out_ uint8_t *counters, uint32 cb)'),
        trim: k.func('bool __stdcall SetProcessWorkingSetSize(intptr h, intptr min, intptr max)'),
        times: k.func('bool __stdcall GetProcessTimes(intptr h, _Out_ uint8_t *created, _Out_ uint8_t *exited, _Out_ uint8_t *kernel, _Out_ uint8_t *user)'),
        close: k.func('bool __stdcall CloseHandle(intptr h)')
      };
    } catch { memApi = false; }
  }
  return memApi || null;
}
function withProcess(pid, fn, access = 0x1000) { // padrão: PROCESS_QUERY_LIMITED_INFORMATION
  const api = loadMemApi();
  if (!api) return null;
  try {
    const h = api.open(access, 0, pid);
    if (!h) return null;
    try { return fn(api, h); } finally { api.close(h); }
  } catch { return null; }
}
function privateWorkingSet(pid) {
  return withProcess(pid, (api, h) => {
    // x64: cb e PageFaultCount (4 + 4 bytes), depois 11 campos de 8 bytes (PeakWorkingSetSize … SharedCommitUsage):
    // PrivateUsage no byte 72, PrivateWorkingSetSize no 80, 96 bytes ao todo
    const buf = Buffer.alloc(96); buf.writeUInt32LE(96, 0);
    if (api.info(h, buf, 96)) return Number(buf.readBigUInt64LE(80));
    const old = Buffer.alloc(80); old.writeUInt32LE(80, 0); // Windows antigo (sem EX2): memória privada comprometida
    return api.info(h, old, 80) ? Number(old.readBigUInt64LE(72)) : null;
  });
}
/** Devolve ao Windows a memória parada de um processo (esvazia o conjunto de trabalho; ela volta conforme é usada). */
function trimWorkingSet(pid) {
  return withProcess(pid, (api, h) => !!api.trim(h, -1, -1), 0x0100 | 0x0400) || false; // PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION
}
/** Hora de criação do processo (FILETIME, BigInt) ou null. */
function processCreated(pid) {
  return withProcess(pid, (api, h) => {
    const c = Buffer.alloc(8), x = Buffer.alloc(8), k = Buffer.alloc(8), u = Buffer.alloc(8);
    return api.times(h, c, x, k, u) ? c.readBigUInt64LE(0) : null;
  });
}
/** Soma da memória (bytes, como no Gerenciador de Tarefas) de um processo e de todos os filhos dele. */
function processTreeMemory(rootPid) {
  const parents = processParents();
  if (!parents || !parents.has(rootPid)) return null;
  // O Windows guarda o PID do pai mesmo depois que ele fecha, e o PID volta a ser usado: um processo antigo (um
  // navegador, por exemplo) pode "ter como pai" um processo nosso que nasceu depois dele. Filho de verdade é
  // criado depois do pai; os outros ficam de fora.
  const created = new Map();
  const born = pid => { if (!created.has(pid)) created.set(pid, processCreated(pid)); return created.get(pid); };
  const pids = [rootPid];
  for (let i = 0; i < pids.length; i++) {
    for (const [pid, parent] of parents) {
      if (parent !== pids[i] || pid === pids[i] || pids.includes(pid)) continue;
      const a = born(pids[i]), b = born(pid);
      if (a == null || b == null || b < a) continue;
      pids.push(pid);
    }
  }
  let bytes = 0;
  for (const pid of pids) bytes += privateWorkingSet(pid) || 0;
  return { bytes, pids };
}

let procCache = null;
/** Nomes dos processos em execução (sem ".exe", minúsculas). */
function processNames() {
  if (procCache && Date.now() - procCache.at < 2000) return procCache.list;
  const direct = snapshotNames();
  const list = direct ? Promise.resolve(direct) : run('tasklist.exe', ['/FO', 'CSV', '/NH']).then(out =>
    [...new Set(out.split(/\r?\n/).map(l => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map(n => n.replace(/\.exe$/i, '').toLowerCase()))]);
  procCache = { at: Date.now(), list };
  return list;
}

/** Comando e argumentos de uma tarefa agendada (pelo XML dela), ou null se não existir. */
async function scheduledTask(name) {
  const xml = await run('schtasks.exe', ['/Query', '/TN', name, '/XML']);
  if (!xml) return null;
  const tag = t => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : ''; };
  return { command: tag('Command'), arguments: tag('Arguments') };
}

module.exports = { regQuery, regValue, processNames, processList, processTreeMemory, privateWorkingSet, trimWorkingSet, scheduledTask, powershell, psQuote, elevate, schtasks };
