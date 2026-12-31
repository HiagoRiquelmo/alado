// O Ambiente da Tela dentro das duas versões ao mesmo tempo, sem aparelhos: imagem que chega à página e som amostra a amostra.
import { spawn } from 'child_process'; import path from 'path'; import { open } from '../janela/par.mjs'; import { sleep } from '../janela/cdp.mjs';
const ID = 'builtin:Basicos/Ambiente da Tela.html', K = JSON.stringify(ID), ps = (f, ...a) => spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, f), ...a], { stdio: 'inherit' });
const HOOK = `{ window.__img=[];const P=CanvasRenderingContext2D.prototype,o=P.putImageData;P.putImageData=function(d,...a){if(d.width>=100&&d.width<=200&&d.height<=120)__img.push([performance.timeOrigin+performance.now(),d.width,d.height,d.data.slice()]),__img.length>900&&__img.shift();return o.call(this,d,...a)};
 window.__som=[];const M=AudioContext.prototype,c=M.createMediaStreamSource;M.createMediaStreamSource=function(s){const n=c.call(this,s),x=this;window.__ctx=x;
 x.audioWorklet.addModule('data:text/javascript,'+encodeURIComponent("registerProcessor('grava',class extends AudioWorkletProcessor{constructor(){super();this.a=new Float32Array(256);this.b=new Float32Array(256);this.n=0}process(i){const c=i[0];if(c&&c[0]){this.a.set(c[0],this.n);this.b.set(c[1]||c[0],this.n)}else{this.a.fill(0,this.n,this.n+128);this.b.fill(0,this.n,this.n+128)}this.n+=128;if(this.n===256){this.port.postMessage([this.a,this.b]);this.a=new Float32Array(256);this.b=new Float32Array(256);this.n=0}return true}})")).then(()=>{const g=new AudioWorkletNode(x,'grava',{numberOfOutputs:0});g.port.onmessage=e=>__som.push([performance.timeOrigin+performance.now(),e.data]);n.connect(g)},e=>console.error('gravador '+e));return n} }`;
const { pages, kill } = await open({ hidden: false, extra: { activeEffect: ID, effectParams: { [ID]: { react: 'Nenhuma' } } } }), both = f => Promise.all(pages.map(f));
try {
  await both(async p => { await p.send('Page.setBypassCSP', { enabled: true }); await p.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOK }); await p.send('Page.reload'); }); await sleep(3000);
  if (!process.env.SO_SOM) { ps('movimento.ps1', '-Mover', '5', '-Parar', '3'); await sleep(8300); }
  const img = await both(p => p.ev(`(()=>{const l=__img,x=l.at(-1);const g=l.slice(1).map((f,i)=>f[0]-l[i][0]).filter(v=>v<60);return x&&{n:l.length,ritmo:+(1000/(g.reduce((a,b)=>a+b,0)/g.length)).toFixed(1),w:x[1],h:x[2],d:[...x[3]]}})()`));
  if (img[0] && img[1]) { let mx = 0, n = 0; img[0].d.forEach((v, i) => { const d = Math.abs(v - img[1].d[i]); if (d) n++; mx = Math.max(mx, d); }); console.log(`IMAGEM quadros ${img[0].n} / ${img[1].n}, ritmo ${img[0].ritmo} / ${img[1].ritmo}, tamanho ${img[0].w}x${img[0].h} / ${img[1].w}x${img[1].h}, última: ${n} bytes diferentes, máx ${mx}`); } else console.log('IMAGEM chegou?', img.map(x => !!x));
  // "Som do PC" pelos ajustes gravados, e recarrega
  await both(async p => { await p.ev(`(async()=>{const s=await api.store.get();s.effectParams[${K}]={...s.effectParams[${K}],react:'Som do PC'};api.store.set('effectParams',s.effectParams)})()`); await sleep(700); await p.send('Page.reload'); }); await sleep(3500);
  await both(p => p.ev('__som.length=0;0')); ps('som.ps1', '-Seg', '6'); await sleep(8500);
  const som = await both(p => p.ev(`(()=>{const B=256,n=__som.length,a=new Float32Array(n*B),b=new Float32Array(n*B),t=[];__som.forEach((x,i)=>{a.set(x[1][0],i*B);b.set(x[1][1],i*B);t.push(x[0])});const f=a.findIndex((v,i)=>v&&a[i+1]&&a[i+5]);const k=x=>[...x.slice(f,f+48000*5)].map(v=>Math.round(v*32768));return {n,taxa:window.__ctx?.sampleRate,f,t:Math.min(...t.map((v,i)=>v-(i+1)*B/48))+f/48,L:k(a),R:k(b)}})()`));
  const [x, y] = som; console.log('SOM blocos', x.n, '/', y.n, 'taxa', x.taxa, '/', y.taxa, 'começo do sinal', x.f, '/', y.f);
  if (x.f >= 0 && y.f >= 0) {
    let best = [1e18, 0]; for (let d = -14000; d <= 14000; d++) { let e = 0; for (let i = 30000; i < 30600; i++) e += Math.abs(x.L[i] - (y.L[i + d] ?? 0)); if (e < best[0]) best = [e, d]; }
    let d = best[1], dif = 0, tot = 0, breaks = 0; const quebra = [];
    for (let i = 16000; i < 220000; i += 256) { const at = q => { let e = 0; for (let k = i; k < i + 256; k++) e += Math.max(Math.abs(x.L[k] - y.L[k + q]), Math.abs(x.R[k] - y.R[k + q])) > 1; return e; }; let e = at(d); if (e > 20) for (let q = d - 1500; q <= d + 1500; q++) { const z = at(q); if (z < 5) { quebra.push(`${(i / 48000).toFixed(2)}s:${q - d}`); d = q; breaks++; e = z; break; } } dif += e; tot += 256; }
    console.log(`SOM amostras ${tot}, diferentes ${dif}, quebras ${breaks}, pico ${x.L.reduce((a, b) => Math.max(a, b), 0)} / ${y.L.reduce((a, b) => Math.max(a, b), 0)}, novo chega ${(y.t - x.t - best[1] / 48 * -1).toFixed(1)} ms depois; quebras (instante:amostras) ${quebra.join(' ')}`);
  }
  const mudos = L => { let n = 0, z = 0; for (let i = 16000; i < 220000; i++) { if (L[i] === 0) { if (++z === 100) n++; } else z = 0; } return n; };
  console.log('SOM blocos mudos no meio do sinal', mudos(x.L), '/', mudos(y.L));
  console.log('erros', pages.map(p => [...new Set(p.errs)].slice(0, 4)));
} finally { kill(); } process.exit(0);
