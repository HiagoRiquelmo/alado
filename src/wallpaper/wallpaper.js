// Mostra o arquivo escolhido (vídeo em loop, sem som, ou imagem animada) cobrindo o monitor.
import { transformCss } from '../common/transform.mjs';
import { loopVideo } from './loopVideo.mjs';

const q = new URLSearchParams(location.search);
const src = q.get('src') || '';
const isVideo = q.get('video') === '1'; // o app decide (src/main/library.js), não a extensão aqui
const fit = { contain: 'contain', fill: 'fill' }[q.get('fit')] || 'cover';
const video = isVideo ? loopVideo(src) : null; // dois <video> que se revezam: a virada do loop não trava
const els = video ? video.els : [document.createElement('img')];
const el = els[0];
// cover = preenche cortando as sobras; fill = estica para caber exatamente; contain = inteira, com faixas pretas
for (const e of els) { e.className = 'm'; e.style.objectFit = fit; }
if (!isVideo) el.src = src;
document.body.append(...els);

// avisa quando o primeiro quadro já foi pintado (a janela entra escondida e só aparece aí, sem piscar).
// Vídeo: o primeiro quadro entregue ao compositor; imagem: decodificada. Mais dois quadros de folga para a pintura.
let readySent = false;
const ready = () => { if (readySent) return; readySent = true; requestAnimationFrame(() => requestAnimationFrame(() => window.wallpaper?.ready())); };
if (isVideo) {
  if (el.requestVideoFrameCallback) el.requestVideoFrameCallback(() => ready());
  el.addEventListener('playing', () => setTimeout(ready, 250), { once: true }); // rede de segurança
} else {
  el.decode().then(ready, ready);
}
el.addEventListener('error', ready, { once: true }); // arquivo ruim: aparece assim mesmo, o app mostra o erro

// Ajuste escolhido na prévia do app (esticar, girar, mover), por cima do ajuste à tela: a mesma regra da prévia
// (src/common/transform.mjs) — translate em % do tamanho da tela, giro e escala em torno do centro.
let transform = '', still = null; // still: quadro parado (pausado), ver freezeImage
function setTransform(json) {
  let v = null;
  try { v = JSON.parse(json || 'null'); } catch {}
  transform = v ? transformCss(v) : '';
  for (const e of els) e.style.transform = transform;
  if (still) still.style.transform = transform;
}
setTransform(q.get('tr'));
window.wallpaper?.onTransform(setTransform);
const report = () => window.wallpaper?.size(innerWidth * devicePixelRatio, innerHeight * devicePixelRatio);
addEventListener('resize', report);
setTimeout(report, 300); setTimeout(report, 1500); // depois que a janela foi para trás dos ícones

// Pausado, o último quadro continua na tela (nada de fundo preto ao voltar para a área de trabalho):
// - vídeo: pause() já congela o quadro atual;
// - imagem animada: o Chromium continua animando um <img> visível, então o quadro atual vai para um canvas
//   e o <img> sai da pintura até voltar.
function freezeImage() {
  const c = still || (still = Object.assign(document.createElement('canvas'), { id: 'still' }));
  c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio;
  c.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh';
  c.style.transform = transform; // o quadro parado fica no mesmo lugar da imagem
  const iw = el.naturalWidth, ih = el.naturalHeight, cw = c.width, ch = c.height;
  if (!iw || !ih) return;
  const s = fit === 'fill' ? null : fit === 'contain' ? Math.min(cw / iw, ch / ih) : Math.max(cw / iw, ch / ih);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
  if (s) ctx.drawImage(el, (cw - iw * s) / 2, (ch - ih * s) / 2, iw * s, ih * s); else ctx.drawImage(el, 0, 0, cw, ch);
  document.body.append(c);
}

window.wallpaper?.onPause(p => {
  if (isVideo) { if (p) video.pause(); else video.play(); return; }
  if (p) { freezeImage(); el.style.display = 'none'; }
  else { el.style.display = ''; still?.remove(); }
});
