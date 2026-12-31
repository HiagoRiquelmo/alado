// Os bytes que a página manda chegam inteiros ao Rust? (sem aparelho: a resposta é false)
import { open } from '../janela/par.mjs'; import { sleep } from '../janela/cdp.mjs';
const { pages, kill } = await open({ hidden: false }); try { await sleep(2000);
  const p = pages[1], r = await p.ev(`(async()=>{const h=chrome.webview,o=h.postMessage.bind(h);let m;h.postMessage=x=>{if(x.includes('cooler:frame'))m=x;return o(x)};const u=Uint8Array.from({length:70001},(_,i)=>(i*31+(i>>8))&255);const a=await api.cooler.frame(u.buffer);const b=Uint8Array.from(atob(JSON.parse(m)[2][0]),c=>c.charCodeAt(0));return [a,b.length===u.length&&b.every((v,i)=>v===u[i])]})()`);
  console.log('resposta', r[0], 'bytes iguais', r[1]);
  for (const x of ["api.cooler.ready()", "api.cooler.status()", "api.cooler.set({brightness:55})", "api.cooler.set({enabled:false})", "api.cooler.status()", "api.cooler.frame(new ArrayBuffer(3))"]) { const [a, b] = await Promise.all(pages.map(q => q.ev(`${x}.then(v=>JSON.stringify(v))`))); console.log(a === b ? 'igual' : 'DIFERENTE', x, a === b ? '' : a + ' | ' + b); }
  console.log('erros', pages.map(q => q.errs.length)); } finally { kill(); } process.exit(0);
