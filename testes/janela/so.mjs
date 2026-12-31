// CPU e memória de uma versão por vez (as duas janelas juntas se cobrem, e a de trás para de desenhar). node so.mjs orig|rust [s]
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { open } from './par.mjs'; import { sleep } from './cdp.mjs';
const only = process.argv[2], k = only === 'rust' ? 1 : 0, sec = process.argv[3] || '10', src = path.resolve(import.meta.dirname, '../../ui/efeitos-extras/efeitos/aurora.html');
const { P, procs, pages, kill } = await open({ only, hidden: false }), p = pages[k], id = String(procs[k].pid), ps = (f, ...a) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, f), ...a]).toString();
const m = n => console.log(only, n, '\n' + ps('medir.ps1', id, id, sec).split(/\r?\n/).slice(0, 14).filter(l => /cpu/.test(l)).map(l => l.replace(/mojom\.\w+/, '')).join('\n'));
try {
  fs.copyFileSync(src, path.join(P[k], 'docs/Alado/Effects/aurora.html')); await p.ev(`api.store.set('activeEffect','user:aurora.html');0`); await sleep(800); await p.send('Page.reload'); await sleep(+process.argv[4] || 5000); if (process.argv[5]) await p.ev(`document.querySelector('.nav-btn[data-view="${process.argv[5]}"]').click();0`), await sleep(3000);
  m('aberta'); if (!process.argv[6]) { ps('win.ps1', id, 'fechar'); await sleep(21000); m('bandeja'); }
} finally { kill(); } process.exit(0);
