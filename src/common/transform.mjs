// Ajuste da imagem escolhido na prévia (esticar, girar, mover) — { sx, sy, rot, x, y }: escala na largura e na altura
// (1 = como o "Ajuste à tela" deixou), giro em graus e deslocamento em fração da tela (0,1 = 10% da largura/altura).
// Uma regra só para a janela (transformEditor.js, coolerStream.js) e o principal (main.js, que grava o que o processo
// do papel de parede lê): o principal carrega este módulo ES com require() (Node 24 do Electron).
export const DEFAULT_TRANSFORM = Object.freeze({ sx: 1, sy: 1, rot: 0, x: 0, y: 0 });
// MAX_OFF: longe o bastante para alcançar a ponta de uma imagem bem mais larga (ou alta) do que a tela, mesmo aumentada
export const MIN_S = 0.2, MAX_S = 4, MAX_OFF = 10;
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
/** Giro em -180..180. */
const normRot = a => { const r = ((a % 360) + 540) % 360 - 180; return r === -180 ? 180 : r; };

/** Ajuste completo e dentro dos limites (aceita o que vier gravado, inclusive nada). */
export function cleanTransform(v) {
  const n = (x, d) => (Number.isFinite(Number(x)) ? Number(x) : d);
  const s = x => round(Math.min(MAX_S, Math.max(MIN_S, n(x, 1))));
  const off = x => round(Math.min(MAX_OFF, Math.max(-MAX_OFF, n(x, 0))));
  return { sx: s(v?.sx), sy: s(v?.sy), rot: round(normRot(n(v?.rot, 0)), 1), x: off(v?.x), y: off(v?.y) };
}

/** O ajuste em CSS, para um elemento que ocupa a tela inteira (translate em % do próprio tamanho = da tela). */
export function transformCss(v) {
  const c = cleanTransform(v);
  return `translate(${c.x * 100}%, ${c.y * 100}%) rotate(${c.rot}deg) scale(${c.sx}, ${c.sy})`;
}

/** Metade do que a tela W×H ocupa nos eixos da imagem girada em rot graus. */
function halfScreen(W, H, rot) {
  const a = rot * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  return [(W * c + H * s) / 2, (W * s + H * c) / 2];
}
/** Escala (sobre Preencher) para a imagem girada cobrir a tela toda; whole: para ela caber inteira na tela. */
export function fitScale(mw, mh, W, H, rot = 0, whole = false) {
  const base = Math.max(W / mw, H / mh);
  if (whole) { const [x, y] = halfScreen(mw * base, mh * base, rot); return Math.min(W / 2 / x, H / 2 / y); }
  const [x, y] = halfScreen(W, H, rot);
  return Math.max(2 * x / (mw * base), 2 * y / (mh * base));
}
/** O ajuste com o deslocamento contido: imagem maior que a tela não deixa sobra; menor, não sai da tela. */
export function clampPan(v, mw, mh, W, H) {
  const c = cleanTransform(v), base = Math.max(W / mw, H / mh), a = c.rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const [ex, ey] = halfScreen(W, H, c.rot);
  const lim = (u, m) => Math.min(m, Math.max(-m, u));
  const dx = c.x * W, dy = c.y * H;
  const u = lim(dx * cos + dy * sin, Math.abs(mw * base * c.sx / 2 - ex)), w = lim(dy * cos - dx * sin, Math.abs(mh * base * c.sy / 2 - ey));
  return cleanTransform({ ...c, x: (u * cos - w * sin) / W, y: (u * sin + w * cos) / H });
}

/**
 * v2.13: o "Ajuste à tela" (Preencher / Esticar / Inteira) saiu das abas — a prévia faz tudo isso. Quem tinha
 * Esticar ('fill') ou Inteira ('contain') ganha o ajuste equivalente sobre Preencher ('cover'), sem a imagem mudar:
 * a escala da prévia é aplicada antes do giro, então multiplicar sx/sy reproduz o ajuste antigo exatamente.
 * mw/mh: tamanho da mídia; W/H: tamanho (ou proporção) da tela. Devolve o ajuste novo (para gravar com fit 'cover').
 */
export function fitToCover(fit, mw, mh, W, H, v) {
  const c = cleanTransform(v);
  if (!(mw > 0 && mh > 0 && W > 0 && H > 0) || (fit !== 'contain' && fit !== 'fill')) return c;
  const cover = Math.max(W / mw, H / mh);
  const kx = fit === 'contain' ? Math.min(W / mw, H / mh) / cover : (W / mw) / cover;
  const ky = fit === 'contain' ? kx : (H / mh) / cover;
  return cleanTransform({ ...c, sx: c.sx * kx, sy: c.sy * ky });
}
