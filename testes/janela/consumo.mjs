// CPU e memória das duas versões, no mesmo cenário (efeito animado, controladora virtual). node consumo.mjs [segundos]
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { open } from './par.mjs'; import { sleep } from './cdp.mjs';
const sec = process.argv[2] || '15', fx = 'aurora.html', src = path.resolve(import.meta.dirname, '../../ui/efeitos-extras/efeitos', fs.readdirSync(path.resolve(import.meta.dirname, '../../ui/efeitos-extras/efeitos')).find(f => /^aurora\.html$/i.test(f)));
const { P, procs, pages, kill } = await open({ hidden: false }), m = n => console.log(`##### ${n}\n` + execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.resolve(import.meta.dirname, 'medir.ps1'), String(procs[0].pid), String(procs[1].pid), sec]).toString().split(/\r?\n/).filter(l => /raiz|TOTAL|principal|renderer|utility/.test(l)).join('\n'));
try {
  for (const [i, p] of pages.entries()) { fs.copyFileSync(src, path.join(P[i], 'docs/Alado/Effects', fx)); await p.ev(`api.store.set('activeEffect','user:${fx}');0`); await sleep(800); await p.send('Page.reload'); }
  await sleep(6000); for (const p of pages) console.log(await p.ev(`(async()=>JSON.stringify([(await api.store.get()).activeEffect,(await api.engine.snapshot()).filter(x=>x.type==='devices').map(x=>x.payload.map(d=>[d.id,d.fps]))]))()`));
  m('janela aberta');
  for (const pr of procs) execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'win.ps1'), String(pr.pid), 'fechar']);
  await sleep(22000); m('na bandeja');
} finally { kill(); } process.exit(0);
