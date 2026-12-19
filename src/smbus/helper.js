'use strict';
// Processo auxiliar do Alado para o RGB que fica no SMBus: memórias e placas-mãe ASRock (roda como administrador).
// Expõe um pipe local com operações RESTRITAS: detectar esses aparelhos e enviar cores para os já detectados.
// Não há comando genérico de leitura/escrita no SMBus.
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SmbusBus } = require('./bus');
const corsair = require('./corsairDram');
const eneDram = require('./eneDram');
const asrock = require('./asrockBoard');

// Cada marca de controlador de memória: Corsair (protocolo próprio) e ENE ("Aura Sync": ASUS, Asgard, G.Skill, TeamGroup…)
const dram = {
  detect(bus, log) {
    const found = corsair.detect(bus, log).map(d => ({ ...d, kind: 'corsair', vendor: 'Corsair' }));
    let ene = [];
    try { ene = eneDram.detect(bus, log, new Set(found.map(d => d.addr))); }
    catch (e) { log('Memória ENE: ' + e.message); } // falha na busca ENE não derruba as Corsair já achadas
    if (!found.length && !ene.length) log('Nenhuma memória RGB compatível encontrada (Corsair ou ENE/Aura Sync)');
    return [...found, ...ene];
  },
  setColors: (bus, dimm, rgb) => (dimm.kind === 'asrock' ? asrock.setColors(dimm, rgb) : dimm.kind === 'ene' ? eneDram.setColors(bus, dimm, rgb) : corsair.setColors(bus, dimm, rgb))
};
const { taskName, helperPaths } = require('./protocol');
const { schtasks, regValue } = require('../common/winsys');
const { createI18n, langFromConfig } = require('../common/i18n');

// Sem ninguém conectado o auxiliar sai: logo depois que o Alado fecha (elevado, ele prenderia o Alado.exe e o instalador
// não conseguiria trocar a versão), ou se o app nem chegou a conectar.
const IDLE_EXIT_MS = 90 * 1000, CLOSED_EXIT_MS = 15 * 1000;

const xmlEscape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Tarefa sob demanda com privilégio elevado: o app inicia o auxiliar depois sem pedir permissão de novo.
 * Registrada por XML (o mesmo que o Agendador gera) com o usuário pelo SID: os cmdlets New-ScheduledTask* às vezes
 * falhavam com "The parameter is incorrect" (visto no memoria.log) e o nome do usuário pode ser ambíguo.
 */
// Registro pelo schtasks.exe com o XML num arquivo (UTF-16). Antes era o Register-ScheduledTask do PowerShell (CIM):
// em alguns Windows ele responde "The parameter is incorrect" no meio do registro e deixa a tarefa num estado em que
// o próprio usuário não consegue iniciá-la (status "N/A") — a RAM pedia permissão de novo e não voltava após o boot.
async function registerTask(exe, args, log) {
  const sid = (() => { try { return require('child_process').execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }).toString().split(',').pop().replace(/["\r\n]/g, ''); } catch { return null; } })();
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Alado: controle de RGB das memorias (${xmlEscape(exe)})</Description></RegistrationInfo>
  <Principals><Principal id="Author">${sid ? `<UserId>${sid}</UserId>` : ''}<LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowStartOnDemand>true</AllowStartOnDemand><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlEscape(exe)}</Command><Arguments>${xmlEscape(args)}</Arguments></Exec></Actions>
</Task>`;
  const file = path.join(require('os').tmpdir(), `alado-task-${process.pid}.xml`);
  try {
    fs.writeFileSync(file, '﻿' + xml, 'utf16le');
    const name = taskName(exe);
    await schtasks(['/Delete', '/TN', name, '/F']); // tarefa velha (talvez no estado quebrado do CIM): fora
    const r = await schtasks(['/Create', '/TN', name, '/XML', file, '/F']);
    log(r.ok ? `Tarefa de inicialização registrada (${name})` : 'Falha ao registrar tarefa: ' + (r.err || r.out));
  } finally { try { fs.rmSync(file, { force: true }); } catch {} }
}

/** Instala o driver PawnIO em silêncio (instalador oficial que vem dentro do app), se ainda não estiver. */
function installDriver(setup, log) {
  try {
    const r = require('child_process').spawnSync(setup, ['-install', '-silent'], { windowsHide: true, timeout: 5 * 60000 });
    log(`Driver PawnIO: instalador terminou com código ${r.status}${r.status === 3010 ? ' (pede reinício)' : ''}`);
    return r.status === 0 || r.status === 3010;
  } catch (e) { log('Driver PawnIO: ' + e.message); return false; }
}

/** Fabricante e modelo da placa-mãe, do SMBIOS que o Windows guarda no registro. */
async function readBoard() {
  const key = 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS';
  const [manufacturer, product] = await Promise.all([regValue(key, 'BaseBoardManufacturer'), regValue(key, 'BaseBoardProduct')]);
  return { manufacturer: manufacturer || '', product: product || '' };
}

/**
 * Controlador de iluminação da placa-mãe (hoje, ASRock). Nas AMD ele costuma estar no barramento auxiliar do chipset;
 * openAux(): abre esse barramento (uma vez só) ou devolve null. Falha aqui nunca atrapalha as memórias.
 */
function detectBoard(main, openAux, board, log) {
  if (!asrock.isAsrock(board.manufacturer)) return [];
  let answered = false; // o controlador respondeu algo que não serviu: o detect() já registrou o quê
  const say = msg => { answered = true; log(msg); };
  for (const open of [openAux, () => main]) {
    try {
      const bus = open();
      const found = bus && asrock.detect(bus, board, say);
      if (found) return [found];
    } catch (e) { log('Placa ASRock: ' + e.message); }
  }
  // as mais novas (B550, B650…) ficam no USB: quem cuida delas é o plugins/ASRock_Polychrome_USB.js
  if (!answered) log(`Placa ASRock ${board.product}: nenhum controlador Polychrome respondeu no SMBus`);
  return [];
}

async function runHelper({ dataDir, exe, taskArgs, register, installDriver: setup }) {
  const { modulesDir, logFile, connFile } = helperPaths(dataDir);
  const token = crypto.randomBytes(24).toString('hex');
  const log = msg => { try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`); } catch {} };
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  log('Auxiliar de memória iniciando');
  // mesma permissão do UAC: driver (se o app pediu) e a tarefa para as próximas vezes, antes de abrir o barramento
  if (setup && fs.existsSync(setup)) installDriver(setup, log);
  if (register && exe) registerTask(exe, taskArgs, log);

  // o erro vai para a interface no idioma escolhido no app (lido do config.json)
  const errorText = e => (e.i18n ? createI18n(langFromConfig(dataDir)).t(e.i18n.key, e.i18n.vars) : e.message);
  const bus = new SmbusBus();
  const board = await readBoard();
  let aux; // undefined = ainda não tentou · null = este chipset não tem (ou não abriu)
  const openAux = () => {
    if (aux !== undefined) return aux;
    aux = null;
    if (bus.kind !== 'PIIX4') return aux;
    const b = new SmbusBus();
    try { b.open(modulesDir, 1); aux = b; log('SMBus auxiliar aberto'); }
    catch (e) { b.close(); log('SMBus auxiliar: ' + e.message); }
    return aux;
  };
  // memórias e, nas ASRock, a placa-mãe: a lista que vai ao app (campo "dimms", nome mantido do protocolo)
  const detectAll = () => [...dram.detect(bus, log), ...detectBoard(bus, openAux, board, log)];
  let dimms = [];
  let busError = null;
  try {
    const kind = bus.open(modulesDir);
    log(`SMBus aberto (${kind})`);
    dimms = detectAll();
  } catch (e) {
    busError = errorText(e);
    log('Erro: ' + e.message);
  }

  const clients = new Set();
  let idleTimer = null;
  const armIdle = ms => { clearTimeout(idleTimer); if (!clients.size) idleTimer = setTimeout(() => { log('Sem clientes, encerrando'); process.exit(0); }, ms); };

  const server = net.createServer(sock => {
    let authed = false;
    let buf = '';
    const reply = obj => { try { sock.write(JSON.stringify(obj) + '\n'); } catch {} };
    const hello = () => reply({ type: 'hello', bus: bus.kind, error: busError, dimms: dimms.map(({ addr, name, leds, firmware, pid, kind, vendor, zones }) => ({ addr, name, leds, firmware, pid, kind, vendor, zones })) });
    const authTimer = setTimeout(() => { if (!authed) sock.destroy(); }, 3000);
    sock.on('data', d => {
      buf += d.toString('utf8');
      if (buf.length > 1e6) { sock.destroy(); return; }
      let i;
      const latest = new Map(); // pente → última cor deste lote: com o barramento ocupado, as do meio já ficaram velhas
      const write = () => {
        for (const [dimm, rgb] of latest) {
          try { dram.setColors(bus, dimm, rgb); } catch (e) { reply({ type: 'error', addr: dimm.addr, error: errorText(e) }); }
        }
        latest.clear();
      };
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (!authed) {
          if (msg.cmd === 'auth' && typeof msg.token === 'string' && msg.token.length === token.length &&
              crypto.timingSafeEqual(Buffer.from(msg.token), Buffer.from(token))) {
            authed = true; clearTimeout(authTimer); clients.add(sock); clearTimeout(idleTimer); hello();
          } else { sock.destroy(); return; }
          continue;
        }
        if (msg.cmd === 'colors') {
          const dimm = dimms.find(x => x.addr === msg.addr);
          if (!dimm || !Array.isArray(msg.rgb)) continue;
          latest.set(dimm, msg.rgb.slice(0, dimm.leds * 3).map(v => Math.max(0, Math.min(255, v | 0))));
        } else if (msg.cmd === 'detect') {
          write();
          if (bus.dev) { try { dimms = detectAll(); busError = null; } catch (e) { busError = errorText(e); log('Erro: ' + e.message); } }
          hello();
        }
      }
      write();
    });
    sock.on('close', () => { if (clients.delete(sock)) armIdle(CLOSED_EXIT_MS); });
    sock.on('error', () => {});
  });
  server.on('error', e => { log('Servidor indisponível: ' + e.message); process.exit(1); });
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    fs.writeFileSync(connFile, JSON.stringify({ port, token, pid: process.pid, started: Date.now() }));
    log(`Aguardando o Alado na porta local ${port}`);
  });
  process.on('exit', () => { try { const c = JSON.parse(fs.readFileSync(connFile, 'utf8')); if (c.pid === process.pid) fs.rmSync(connFile, { force: true }); } catch {} });
  armIdle(IDLE_EXIT_MS);
}

module.exports = { runHelper, detectBoard };
