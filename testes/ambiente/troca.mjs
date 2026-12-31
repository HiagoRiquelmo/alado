// Ligar, desligar, pausar e recarregar no app novo; e o que fica rodando depois. Usa só a ponte, sem aparelhos.
import { execFileSync } from 'child_process'; import { open } from '../janela/par.mjs'; import { sleep } from '../janela/cdp.mjs';
const { procs, pages: [, p], kill } = await open({ only: 'rust', hidden: false, extra: { activeEffect: 'builtin:Basicos/Cor Solida.html' } });
const threads = () => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${procs[1].pid}).Threads.Count`]).toString().trim(), J = async x => JSON.stringify(await p.ev(x));
const ask = `navigator.mediaDevices.getUserMedia({audio:{mandatory:{chromeMediaSource:'desktop'}}})`;
try {
  await sleep(2500); const t0 = threads();
  console.log('dois pedidos juntos', await J(`Promise.all([api.screen.startNative(60),api.screen.startNative(120)])`));
  console.log('quadros em 1 s', await J(`new Promise(r=>{let n=0;const off=api.screen.onFrame(f=>n++);setTimeout(()=>{off();r(n>0)},1000)})`));
  console.log('desligada: quadros', await J(`(async()=>{await api.screen.stopNative();let n=0;const off=api.screen.onFrame(()=>n++);await new Promise(r=>setTimeout(r,800));off();return n})()`));
  console.log('liga e desliga 30x', await J(`(async()=>{let ok=0;for(let i=0;i<30;i++){const a=api.screen.startNative(60);if(i%2)await a;api.screen.stopNative()}const r=await api.screen.startNative(60);await api.screen.stopNative();return r.ok})()`));
  console.log('som 20x', await J(`(async()=>{for(let i=0;i<20;i++){const q=${ask};if(i%2)(await q).getTracks().forEach(t=>t.stop());else q.then(s=>s.getTracks().forEach(t=>t.stop()))}await new Promise(r=>setTimeout(r,1500));return 'ok'})()`));
  console.log('fim da faixa avisa', await J(`(async()=>{const s=await ${ask};window.__s=s;return [s.getAudioTracks().length,s.getVideoTracks().length,s.getAudioTracks()[0].readyState]})()`));
  await p.send('Page.reload'); await sleep(2500);
  console.log('threads antes', t0, 'depois', threads(), 'erros', p.errs.slice(0, 4));
} finally { kill(); } process.exit(0);
