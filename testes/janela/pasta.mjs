// Escolher programa e pasta nos diálogos do Windows. node pasta.mjs orig|rust
import path from 'path'; import { execFileSync } from 'child_process'; import { open } from './par.mjs'; import { sleep } from './cdp.mjs';
const only = process.argv[2], k = only === 'rust' ? 1 : 0, { P, procs, pages, kill } = await open({ only, hidden: false }), p = pages[k];
const win = (...a) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'win.ps1'), String(procs[k].pid), ...a]).toString().trim();
const d = async (n, call, text, times) => { await p.ev(`window.__d=null;${call}.then(x=>__d=x,e=>__d='ERRO '+e.message);0`); await sleep(1500); let i = 0; do { win('escolher', text); await sleep(900); } while (++i < times && await p.ev('__d===null')); console.log(only, n, (await p.ev('JSON.stringify(__d)')).split('par').pop(), 'cliques', i, win('ver')); };
try { await sleep(1500); await d('programa', `api.profiles.pickExe().then(x=>({...x,icon:x.icon.length}))`, 'C:\\Windows\\System32\\notepad.exe', 2); await d('pasta', `api.folders.add('component')`, path.join(P[k], 'midia'), 3); } finally { kill(); } process.exit(0);
