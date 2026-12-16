// Comparação de quadros de cores: a janela (sampler.js) e o motor (engine.js) só mandam adiante o que mudou.
// Roda dezenas de vezes por segundo em todos os LEDs: laço simples, sem função por byte.
// O motor carrega este módulo ES com require(), como o principal faz com transform.mjs.

/** Mesmos valores? tol: diferença que ainda conta como igual. */
export function sameBytes(a, b, tol = 0) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; if (d > tol || d < -tol) return false; }
  return true;
}

const sameGrid = (a, b) => a === b || (!!a && !!b && a.w === b.w && a.h === b.h && sameBytes(a.data, b.data));

function sameGroup(a = {}, b = {}, same) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (!same(a[k], b[k])) return false;
  return true;
}

/** Quadro de um dispositivo igual ao anterior: { device: {w,h,data}, subs: {nome: {w,h,data}}, channels: {nome: bytes} }. */
export const sameDeviceFrame = (a, b) => !!a && !!b && sameGrid(a.device, b.device) &&
  sameGroup(a.subs, b.subs, sameGrid) && sameGroup(a.channels, b.channels, sameBytes);

/** Quadro de todos os dispositivos ({ id: quadro }) igual ao anterior. */
export const samePayload = (a, b) => !!b && sameGroup(a, b, sameDeviceFrame);
