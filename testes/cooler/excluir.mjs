// Excluir a imagem em uso tira a imagem da tela do watercooler (tela SIMULADA) e ela só volta quando outra é escolhida.
// Precisa do app compilado com --features tela-falsa. node excluir.mjs <alado.exe> <pasta de trabalho>
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { connect, sleep } from '../janela/cdp.mjs';
const [exe, work] = process.argv.slice(2).map(f => path.resolve(f)), UI = process.env.ALADO_UI || path.resolve(import.meta.dirname, '../../ui'), ini = path.join(UI, 'build/biblioteca-inicial/cooler');
const P = fs.mkdtempSync(path.join(work, 'excluir-')), T = path.join(P, 'tela'), port = 20000 + process.pid % 40000;
fs.mkdirSync(T); fs.mkdirSync(path.join(P, 'data')); fs.writeFileSync(path.join(P, 'data/config.json'), JSON.stringify({ app: { startWithWindows: false, language: 'pt-BR' } }));
const proc = spawn(exe, [`--profile=${P}`, '--no-hardware', '--hidden'], { stdio: 'ignore', env: { ...process.env, ALADO_TELA: T, ALADO_UI: UI, ALADO_DEPURAR: String(port) } });
const lines = () => fs.existsSync(T + '/log.txt') ? fs.readFileSync(T + '/log.txt', 'utf8').trim().split('\n').map(l => l.split(' ').slice(1, 3).join(' ')) : [];
const frames = () => lines().filter(l => l.startsWith('quadro')).length, last = () => lines().filter(l => l.startsWith('comando')).at(-1);
let bad = 0; const ok = (n, v, extra = '') => { if (!v) bad++; console.log(v ? 'ok   ' : 'FALHA', n, extra); };
const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(100); } return false; };
try {
  const c = await connect(port, 40), files = fs.readdirSync(ini).map(f => path.join(ini, f)); await sleep(1000);
  const nav = v => c.ev(`document.querySelector('.nav-btn[data-view="${v}"]').click()`), pill = () => c.ev(`document.querySelector('.cooler-conn')?.textContent`);
  const use = f => c.ev(`(async()=>{const r=await api.library.importPaths([${JSON.stringify(f)}],'cooler');const id=r.added[0]||r.duplicates[0];const {setCooler}=await import(new URL('js/coolerStream.js',location.href).href);await setCooler({item:id,enabled:true});return id})()`);
  const button = t => c.ev(`(()=>{const b=[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&b.textContent.trim()===${JSON.stringify(t)}).at(-1);b?.click();return !!b})()`);
  await nav('cooler'); const a = await use(files[0]);
  ok('a animação vai para a tela', await until(() => frames() > 5)); ok('a tela está no modo ao vivo', (await pill())?.includes('conectado'), await pill());
  // como a pessoa faz: ⋯ → excluir → confirmar → excluir assim mesmo
  await until(() => c.ev(`!!document.querySelector('.lib-card.active .thumb-tools button')`)); await c.ev(`document.querySelector('.lib-card.active .thumb-tools button').click()`); await sleep(300);
  const label = await c.ev(`api.i18n?.get?.().then(d=>[d.dict['library.removeMenu'],d.dict['common.delete'],d.dict['library.removeAnyway']])`).catch(() => null);
  const dict = JSON.parse(fs.readFileSync(path.join(UI, 'src/locales/pt-BR/library.json'))), common = JSON.parse(fs.readFileSync(path.join(UI, 'src/locales/pt-BR/common.json')));
  const steps = label || [dict.removeMenu, common.delete, dict.removeAnyway];
  for (const s of steps) ok(`clicou em "${s}"`, await until(() => button(s), 3000));
  ok('saiu da biblioteca', await until(() => c.ev(`api.library.list('cooler').then(l=>!l.items.some(i=>i.id===${JSON.stringify(a)})&&!l.usage.cooler)`)));
  await sleep(1500); const n = frames(), cmd = last();
  ok('a tela volta ao modo dela (sai do ao vivo)', cmd === 'comando realtimeDisplay' && lines().at(-1) === cmd, `último: ${lines().at(-1)}`);
  await nav('wallpaper'); await sleep(300); await nav('cooler'); await sleep(2500);
  ok('abrir a aba sem imagem não toma a tela', lines().at(-1) === 'comando realtimeDisplay' && frames() === n, `último: ${lines().at(-1)}`);
  ok('prévia vazia', await c.ev(`!!document.querySelector('.te-stage.empty')`)); console.log('      pílula:', await pill());
  ok('quadro atrasado não religa a tela', await c.ev(`api.cooler.frame(new Uint8Array([255,216,255,217]).buffer)`) === false && frames() === n);
  await use(files[1]); ok('outra animação aparece na hora', await until(() => frames() > n + 3)); ok('e a pílula acompanha', await until(async () => (await pill())?.includes('conectado'), 4000), await pill());
  await c.ev(`import(new URL('js/coolerStream.js',location.href).href).then(m=>m.setCooler({enabled:false}))`); await sleep(1200);
  ok('desligar continua devolvendo a tela', lines().at(-1) === 'comando realtimeDisplay', lines().at(-1)); ok('sem erros na página', !c.errs.length, c.errs.join(' | '));
} catch (e) { bad++; console.log('FALHA', e.message); } finally { proc.kill(); }
console.log(bad ? `${bad} falha(s)` : 'tudo certo'); process.exit(bad ? 1 : 0);
