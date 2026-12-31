// Comportamento de janela nas duas versões, com perfil de teste e sem hardware. node janela.mjs orig|rust
import path from 'path'; import { spawn, execFileSync } from 'child_process'; import { open, S, ELECTRON } from './par.mjs'; import { connect, sleep } from './cdp.mjs';
const only = process.argv[2], k = only === 'rust' ? 1 : 0, ping = 'C:\\Windows\\System32\\PING.EXE', log = (...a) => console.log(...a);
const { P, procs, pages, kill } = await open({ only, hidden: false, extra: { shortcuts: { enabled: true, keys: { next: 'Control+Alt+Shift+F22' } }, profiles: { list: [{ id: 'p', exe: ping, name: 'Ping', effect: 'x', rule: 'open' }] } } });
let id = procs[k].pid, p = pages[k]; const win = f => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'win.ps1'), String(id), f || 'ver']).toString().trim();
const segunda = () => spawn(k ? path.join(S, 'alvo/release/alado.exe') : ELECTRON, [...(k ? [] : [path.join(S, 'copia')]), `--profile=${P[k]}`, '--no-hardware'], { stdio: 'ignore' });
try {
  await sleep(1500); await p.ev(`window.__ev=[];api.onTray(x=>__ev.push(['bandeja',x]));api.profiles.onActive(x=>__ev.push(['perfil',x&&x.id]));api.onBackground(x=>__ev.push(['fundo',x]));0`);
  log('aberta', win()); log('atalhos', JSON.stringify(await p.ev('api.shortcuts.status()'))); win('tecla'); await sleep(300);
  const pg = spawn(ping, ['-n', '3', '127.0.0.1'], { stdio: 'ignore', windowsHide: true }); await p.ev(`api.store.set('profiles.list',[{id:'p',exe:${JSON.stringify(ping)},name:'Ping',effect:'x',rule:'open'},{id:'q',exe:'C:\\\\x.exe',effect:'y',rule:'focus'}])`); await sleep(700);
  log('perfil', JSON.stringify(await p.ev('api.profiles.current()'))); await sleep(2800); log('perfil depois', JSON.stringify(await p.ev('api.profiles.current()')), 'ping vivo', pg.exitCode === null);
  log('avisos', JSON.stringify(await p.ev('__ev')));
  await p.ev(`api.folders.add('effect').then(x=>window.__d=x);0`); await sleep(1200); log('diálogo', win('cancelar')); await sleep(600); log('cancelado', String(await p.ev('JSON.stringify(window.__d)')).split('par').pop());
  await p.ev(`api.effects.import().then(x=>window.__d=x);0`); await sleep(1000); log('diálogo 2', win('cancelar')); await sleep(500); log('cancelado 2', await p.ev('JSON.stringify(window.__d)'));
  log('fechar', win('fechar')); const s = segunda(); await sleep(1500); log('segunda abertura', win(), 'saiu', s.exitCode);
  log('memória', await p.ev('api.system.memory().then(JSON.stringify)'));
  await p.ev(`api.store.set('app.closeToTray',false);0`); await sleep(200); const t = Date.now(); const fim = new Promise(r => procs[k].on('exit', c => r(c))); if (procs[k].exitCode === null) { win('fechar'); log('saiu com', await Promise.race([fim, sleep(6000).then(() => 'NÃO SAIU')]), Date.now() - t - 1000, 'ms ~'); }
  await sleep(500); log('processos que sobraram:', execFileSync('powershell', ['-NoProfile', '-Command', `@(Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*par*${k ? 'rust' : 'orig'}*' -and $_.Name -ne 'powershell.exe' -and $_.Name -ne 'node.exe' }).Count`]).toString().trim());
  log('erros', JSON.stringify([...new Set(p.errs)].slice(0, 5)));
} finally { kill(); } process.exit(0);
