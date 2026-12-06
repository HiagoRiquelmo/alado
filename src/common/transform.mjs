// Ajuste da imagem escolhido na prévia (esticar, girar, mover) — { sx, sy, rot, x, y }: escala na largura e na altura
// (1 = como o "Ajuste à tela" deixou), giro em graus e deslocamento em fração da tela (0,1 = 10% da largura/altura).
// Uma regra só para a janela (transformEditor.js, coolerStream.js) e o principal (main.js, que grava o que o processo
// do papel de parede lê): o principal carrega este módulo ES com require() (Node 24 do Electron).
export const DEFAULT_TRANSFORM = Object.freeze({ sx: 1, sy: 1, rot: 0, x: 0, y: 0 });
export const MIN_S = 0.2, MAX_S = 4;
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
/** Giro em -180..180. */
const normRot = a => { const r = ((a % 360) + 540) % 360 - 180; return r === -180 ? 180 : r; };

/** Ajuste completo e dentro dos limites (aceita o que vier gravado, inclusive nada). */
export function cleanTransform(v) {
  const n = (x, d) => (Number.isFinite(Number(x)) ? Number(x) : d);
  const s = x => round(Math.min(MAX_S, Math.max(MIN_S, n(x, 1))));
  const off = x => round(Math.min(1, Math.max(-1, n(x, 0))));
  return { sx: s(v?.sx), sy: s(v?.sy), rot: round(normRot(n(v?.rot, 0)), 1), x: off(v?.x), y: off(v?.y) };
}

/** O ajuste em CSS, para um elemento que ocupa a tela inteira (translate em % do próprio tamanho = da tela). */
export function transformCss(v) {
  const c = cleanTransform(v);
  return `translate(${c.x * 100}%, ${c.y * 100}%) rotate(${c.rot}deg) scale(${c.sx}, ${c.sy})`;
}
