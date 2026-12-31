// Diálogos com escolha, arrastar arquivo do Windows e (só no novo) o menu da bandeja. node entrada.mjs orig|rust
import path from 'path'; import { execFileSync } from 'child_process'; import { open, norm, roots } from './par.mjs'; import { sleep } from './cdp.mjs';
const only = process.argv[2], k = only === 'rust' ? 1 : 0, WM = process.argv[3], { P, procs, pages, kill } = await open({ only, hidden: false }), p = pages[k], M = f => path.join(P[k], 'midia', f);
const win = (...a) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'win.ps1'), String(procs[k].pid), ...a]).toString().trim();
const show = (n, v) => console.log(n, norm(String(v), P[k], roots[k]).replace(/"(addedAt|usedAt)":\d+/g, '"$1":0').slice(0, 700));
const dialog = async (n, call, text) => { await p.ev(`window.__d=null;${call}.then(x=>__d=x,e=>__d='ERRO '+e.message);0`); await sleep(1500); win('escolher', text); await sleep(1500); show(n, await p.ev('JSON.stringify(__d)')); };
try {
  await sleep(1500);
  await dialog('biblioteca', `api.library.import('wallpaper')`, `"${M('um.png')}" "${M('Dois.GIF')}"`); await dialog('efeito', 'api.effects.import()', path.join(P[k], 'extra', 'E.html')); await dialog('pasta', `api.folders.add('component')`, path.join(P[k], 'midia')); await dialog('programa', `api.profiles.pickExe().then(x=>({...x,icon:x.icon.length>500}))`, 'C:\\Windows\\System32\\notepad.exe');
  await p.ev(`document.querySelector('.nav-btn[data-view="wallpaper"]').click();0`); await sleep(1000);
  await p.ev(`window.__q=[];document.addEventListener('drop',async e=>{const f=[...e.dataTransfer.files];__q.push(f.map(x=>x.name))},true);0`);
  for (const type of ['dragEnter', 'dragOver', 'drop']) { await p.send('Input.dispatchDragEvent', { type, x: 700, y: 450, data: { items: [], files: [M('v.mp4'), M('copia.png'), M('n.txt')], dragOperationsMask: 1 } }); await sleep(200); }
  await sleep(2000); show('soltou', await p.ev('JSON.stringify(__q)')); show('depois de soltar', await p.ev(`api.library.list('wallpaper').then(l=>JSON.stringify(l.items.map(i=>[i.name,i.ext,i.size,i.scopes])))`));
  if (WM) { await p.ev('window.__t=[];api.onTray(x=>__t.push(x));0'); console.log('menu', win('menu', `${WM},40,40,13`)); await sleep(300); show('escolheu', await p.ev('JSON.stringify(__t)')); }
  console.log('erros', p.errs.slice(0, 4));
} finally { kill(); } process.exit(0);
