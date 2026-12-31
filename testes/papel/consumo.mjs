// CPU (de um núcleo) e memória só do papel de parede, tocando e atrás de uma tela cheia: node consumo.mjs rust|orig
import path from 'path'; import { execFileSync, spawn } from 'child_process'; import { open, S } from '../janela/par.mjs'; import { sleep } from '../janela/cdp.mjs';
const qual = process.argv[2], B = 'C:/Alado/alado/build/biblioteca-inicial/wallpaper/';
const { pages, procs, kill } = await open({ only: qual }), i = qual === 'rust' ? 1 : 0, p = pages[i];
const ps = c => execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' });
const arvore = () => { const l = JSON.parse(ps('Get-CimInstance Win32_Process | select ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress')), r = l.find(x => x.CommandLine?.includes('--alado-wallpaper=') && x.ParentProcessId === procs[i].pid), s = [r.ProcessId]; for (let k = 0; k < s.length; k++) s.push(...l.filter(x => x.ParentProcessId === s[k] && !s.includes(x.ProcessId)).map(x => x.ProcessId)); return s; };
const cpu = ids => Number(ps(`(Get-Process -Id ${ids} | % { $_.TotalProcessorTime.TotalMilliseconds } | measure -Sum).Sum`).replace(',', '.'));
const mede = async (ids, s) => { const a = cpu(ids), t = performance.now(); await sleep(s * 1000); return ((cpu(ids) - a) / (performance.now() - t) * 100).toFixed(1); };
try {
  await sleep(2500); await p.ev(`(async()=>{window.__m=[];api.wallpaper.onMemory(m=>__m.push(m));const a=await api.library.importPaths([${JSON.stringify((B + (process.argv[3] || 'bisao-no-velho-oeste.mp4')).replaceAll('/', '\\'))}],'wallpaper');await api.wallpaper.set({item:a.added[0],enabled:true});api.wallpaper.watchMemory(true)})()`);
  for (let k = 0; k < 40 && (await p.ev('__m.at(-1)?.copy')) !== 'in-use'; k++) await sleep(500); await sleep(3000); const ids = arvore(); const c = await mede(ids, 10); const f = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'cheia.ps1'), '-Seg', '8'], { stdio: 'ignore' }); await sleep(3500); const c2 = await mede(ids, 3); await new Promise(r => f.on('exit', r)); await sleep(700); const c3 = await mede(ids, 4);
  console.log(qual, 'processos', ids.length, '| tocando', c + '%', '| atrás de tela cheia', c2 + '%', '| de volta', c3 + '%', '|', JSON.stringify(await p.ev('__m.at(-1)')));
} finally { kill(); await sleep(3000); } process.exit(0);
