// MOTOR MUSICAL — REGRAS DE COR (definidas pelo dono do projeto; vêm do motor anterior sem mudança de sentido)
//   Triste ↔ Alegre   azul puro até 42%, passagem discreta por verde-azulado, amarelo puro de 58% em diante
//   Calmo ↔ Raiva     ciano até 15%, vermelho carmesim em 60%, roxo puro de 90% em diante
//   Paleta            cor de Triste ↔ Alegre, a mistura das duas (saturação reforçada) e a cor de Calmo ↔ Raiva
//   Nunca rosa claro; entre cores distantes na fita o meio escurece em vez de virar outra cor.
export const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);

function ramp(keys, n = 21) {
  return Array.from({ length: n }, (_, i) => {
    const x = i / (n - 1);
    let k = 0; while (k < keys.length - 2 && x > keys[k + 1][0]) k++;
    const [x0, a] = keys[k], [x1, b] = keys[k + 1], f = x1 > x0 ? clamp((x - x0) / (x1 - x0)) : 0;
    return [0, 1, 2].map(c => Math.round(a[c] + (b[c] - a[c]) * f));
  });
}
const BLUE = [30, 90, 225], YELLOW = [255, 200, 20];
const CYAN = [0, 200, 225], CRIMSON = [200, 12, 45], PURPLE = [115, 30, 200];
export const AXIS_GRADIENTS = {
  valence: ramp([[0, BLUE], [0.42, BLUE], [0.5, [95, 150, 150]], [0.58, YELLOW], [1, YELLOW]]),
  agitation: ramp([[0, CYAN], [0.15, CYAN], [0.6, CRIMSON], [0.9, PURPLE], [1, PURPLE]])
};

export function gradientAt(stops, t, out = [0, 0, 0]) {
  const p = clamp(t) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(p)), f = p - i;
  for (let c = 0; c < 3; c++) out[c] = stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f;
  return out;
}
export const hue = c => {
  const r = c[0], g = c[1], b = c[2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx === mn) return -1;
  const d = mx - mn;
  return mx === r ? ((g - b) / d + 6) % 6 * 60 : mx === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
};
/** Ajusta a saturação para s (0..1) sem mudar matiz nem brilho máximo. Escreve em c. */
export function saturateTo(c, s) {
  const mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]);
  if (mx <= 0 || mx === mn) return c;
  const k = s / ((mx - mn) / mx);
  for (let i = 0; i < 3; i++) c[i] = clamp(mx - (mx - c[i]) * k, 0, 255);
  return c;
}
/** Rosa claro nunca: magenta/rosa claro e pouco saturado vira magenta escuro. Escreve em c. */
export function noLightPink(c) {
  const h = hue(c), mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]);
  if (h < 290 || h > 350 || mx < 120) return c;
  if ((mx - mn) / mx > 0.85 && mx < 190) return c;
  const k = Math.min(1, 170 / mx);
  for (let i = 0; i < 3; i++) c[i] *= k;
  return saturateTo(c, 0.95);
}
/** Paleta das 3 cores para a posição (v, a) nas duas réguas. Escreve em pal[0..2]. */
export function paletteFor(v, a, pal) {
  gradientAt(AXIS_GRADIENTS.valence, v, pal[0]);
  gradientAt(AXIS_GRADIENTS.agitation, a, pal[2]);
  for (let c = 0; c < 3; c++) pal[1][c] = (pal[0][c] + pal[2][c]) / 2;
  saturateTo(pal[1], 0.85);
  for (const col of pal) noLightPink(col);
  return pal;
}
/** Quanto escurecer a passagem entre duas cores vizinhas (0..0,6): matizes distantes não viram uma terceira cor. */
export function dipBetween(a, b) {
  const ha = hue(a), hb = hue(b);
  if (ha < 0 || hb < 0) return 0;
  const dh = Math.min(Math.abs(ha - hb), 360 - Math.abs(ha - hb));
  return 0.6 * clamp((dh - 70) / 60);
}
