// Quadros por segundo da página e do efeito, uma versão por vez. node ritmo.mjs orig|rust
import fs from 'fs'; import path from 'path'; import { open } from './par.mjs'; import { sleep } from './cdp.mjs';
const only = process.argv[2], k = only === 'rust' ? 1 : 0, { P, pages, kill } = await open({ only, hidden: false }), p = pages[k];
try {
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../ui/efeitos-extras/efeitos/aurora.html'), path.join(P[k], 'docs/Alado/Effects/aurora.html')); await p.ev(`api.store.set('activeEffect','user:aurora.html');0`); await sleep(800); await p.send('Page.reload'); await sleep(25000);
  console.log(only, await p.ev(`(async()=>{let raf=0,on=1;const msgs={};const f=()=>{raf++;on&&requestAnimationFrame(f)};f();const l=e=>{const t=(e.data&&(e.data.type||e.data.t||Object.keys(e.data)[0]))||typeof e.data;msgs[t]=(msgs[t]||0)+1};addEventListener('message',l);await new Promise(r=>setTimeout(r,5000));on=0;removeEventListener('message',l);return JSON.stringify({raf:raf/5,msgs,chromium:navigator.userAgent.match(/Chrome.[0-9.]+/)[0],iframes:[...document.querySelectorAll('iframe')].map(i=>[i.id,i.className,i.clientWidth,i.clientHeight]),videos:document.getAnimations().length,store:(await api.store.get()).ui.fps})})()`));
} finally { kill(); } process.exit(0);
