// Do arquivo até a tela: o app inteiro (página, ponte e protocolo) mandando para uma tela SIMULADA, original e novo lado a lado.
// Precisa do app compilado com --features tela-falsa em ALADO_EXE. node tela.mjs [arquivo...] (sem arquivo: os da biblioteca inicial)
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { profile, PORTAS, S, ELECTRON } from '../janela/par.mjs'; import { connect, sleep } from '../janela/cdp.mjs';
const UI = path.resolve(import.meta.dirname, '../../ui'), ini = path.join(UI, 'build/biblioteca-inicial/cooler');
const files = process.argv[2] ? process.argv.slice(2).map(f => path.resolve(f)) : fs.readdirSync(ini).map(f => path.join(ini, f));
if (!fs.readFileSync(path.join(S, 'copia/src/main/coolerLcd.js'), 'utf8').includes('ALADO_TELA')) throw new Error('cópia do original sem a tela simulada');
const P = ['orig', 'rust'].map(n => profile('tela-' + n)), T = P.map(p => { const d = path.join(p, 'tela'); fs.mkdirSync(d); return d; }), env = i => ({ ...process.env, ALADO_TELA: T[i] });
const procs = [spawn(ELECTRON, [path.join(S, 'copia'), `--profile=${P[0]}`, '--no-hardware', '--hidden', '--remote-debugging-port=' + PORTAS[0]], { stdio: 'ignore', env: env(0) }), spawn(process.env.ALADO_EXE, [`--profile=${P[1]}`, '--no-hardware', '--hidden'], { stdio: 'ignore', env: { ...env(1), ALADO_UI: UI, ALADO_DEPURAR: String(PORTAS[1]) } })];
const lines = i => fs.existsSync(T[i] + '/log.txt') ? fs.readFileSync(T[i] + '/log.txt', 'utf8').trim().split('\n').map(l => l.split(' ')) : [];
try {
  const c = await Promise.all(PORTAS.map(p => connect(p, 40))); await sleep(2500);
  for (const f of files) {
    const from = [0, 1].map(i => lines(i).length);
    // como a pessoa faz: a aba aberta, o arquivo adicionado e "Usar"
    await Promise.all(c.map((p, i) => p.ev(`(async()=>{document.querySelector('.nav-btn[data-view="cooler"]').click();const r=await api.library.importPaths([${JSON.stringify(f)}],'cooler');const {setCooler}=await import(new URL('js/coolerStream.js',location.href).href);await setCooler({item:r.added[0]||r.items?.[0]?.id||r.existing?.[0],enabled:true,transform:{sx:1,sy:1,rot:0,x:0,y:0}});return JSON.stringify(r).slice(0,150)})()`))); await sleep(9000);
    const q = [0, 1].map(i => lines(i).slice(from[i]).filter(l => l[1] === 'quadro')), gap = q.map(l => l.slice(1).map((x, k) => x[0] - l[k][0]).sort((a, b) => a - b)), med = q.map((_, i) => gap[i][gap[i].length >> 1]);
    const n = Math.min(q[0].length, q[1].length, 12), a = [0, 1].map(i => Array.from({ length: n }, (_, k) => fs.readFileSync(`${T[i]}/${q[i][k][2].padStart(4, '0')}.jpg`, 'base64')));
    const d = n ? await c[1].ev(`(async()=>{const px=async s=>{const b=await createImageBitmap(new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))]));const k=new OffscreenCanvas(b.width,b.height),x=k.getContext('2d');x.drawImage(b,0,0);return [b.width+'x'+b.height,x.getImageData(0,0,b.width,b.height).data]};const [A,B]=${JSON.stringify(a)};const o=[];for(let i=0;i<A.length;i++){const [t,p]=await px(A[i]),[u,q]=await px(B[i]);let s=0;for(let j=0;j<p.length;j++)s+=Math.abs(p[j]-q[j]);o.push([t,u,+(s/p.length*4/3).toFixed(2)])}return JSON.stringify(o)})()`).catch(e => String(e)) : 'sem quadros';
    console.log(path.basename(f), '\n  quadros em 9 s: original', q[0].length, '· novo', q[1].length, '| intervalo (ms): original', med[0], '· novo', med[1], '\n  diferença média por quadro (de 255):', d);
  }
  for (const i of [0, 1]) { const l = lines(i); console.log(i ? 'novo' : 'original', 'do último comando ao 1º quadro:', l.find(x => x[1] === 'quadro')?.[0] - l.filter(x => x[1] === 'comando').at(-1)?.[0], 'ms'); }
  console.log('comandos original:', lines(0).filter(l => l[1] === 'comando').map(l => l[2]).join(' ')); console.log('comandos novo:    ', lines(1).filter(l => l[1] === 'comando').map(l => l[2]).join(' ')); c.forEach((p, i) => console.log(i ? 'erros novo' : 'erros original', p.errs));
} finally { procs.forEach(p => p.kill()); } process.exit(0);
