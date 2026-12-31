// CPU do Ambiente da Tela, uma versão por vez. node consumo.mjs orig|rust tela|som
import { spawn, execFileSync } from 'child_process'; import path from 'path'; import { open } from '../janela/par.mjs'; import { sleep } from '../janela/cdp.mjs';
const [, , only, modo] = process.argv, k = only === 'rust' ? 1 : 0, ID = 'builtin:Basicos/Ambiente da Tela.html', ps = (f, ...a) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, f), ...a];
const { procs, kill } = await open({ only, hidden: false, extra: { activeEffect: ID, effectParams: { [ID]: { react: modo === 'som' ? 'Som do PC' : 'Nenhuma' } } } }), id = String(procs[k].pid);
try {
  await sleep(4000); execFileSync('powershell', ps('../janela/win.ps1', id, 'fechar')); await sleep(9000);
  if (modo === 'som') spawn('powershell', ps('som.ps1', '-Seg', '14')); else spawn('powershell', ps('movimento.ps1', '-Mover', '15', '-Parar', '0')); await sleep(1500);
  const l = execFileSync('powershell', ps('../janela/medir.ps1', id, id, '10')).toString().split(/\r?\n/), end = l.findIndex(x => /^TOTAL/.test(x));
  console.log(only, modo, l.slice(1, end).map(x => [x.split(/\s+/).slice(0, 2).join(' ').replace('msedgewebview2.exe', 'wv').replace('.exe', ''), x.match(/cpu\s+([\d,]+)/)?.[1]]).filter(x => x[1] !== '0,00').map(x => x.join('=')).join('  '), '|', l[end]);
} finally { kill(); } process.exit(0);
