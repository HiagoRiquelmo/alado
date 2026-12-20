import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cleanTransform, transformCss, DEFAULT_TRANSFORM, fitToCover, fitScale, clampPan } from '../src/common/transform.mjs';

test('cleanTransform: vazio vira o padrão', () => {
  assert.deepEqual(cleanTransform(undefined), { ...DEFAULT_TRANSFORM });
  assert.deepEqual(cleanTransform({ sx: 'x', rot: null }), { sx: 1, sy: 1, rot: 0, x: 0, y: 0 });
});
test('cleanTransform: limites de escala e deslocamento', () => {
  assert.deepEqual(cleanTransform({ sx: 10, sy: 0.01, x: 50, y: -50 }), { sx: 4, sy: 0.2, rot: 0, x: 10, y: -10 });
});
test('cleanTransform: giro normalizado em (-180, 180] e arredondado', () => {
  assert.equal(cleanTransform({ rot: 270 }).rot, -90);
  assert.equal(cleanTransform({ rot: -180 }).rot, 180);
  assert.equal(cleanTransform({ rot: 540 }).rot, 180);
  assert.equal(cleanTransform({ rot: 12.345 }).rot, 12.3);
  assert.equal(cleanTransform({ sx: 1.23456 }).sx, 1.235);
});
test('transformCss: mesma string que o papel de parede e a prévia usavam', () => {
  assert.equal(transformCss({ sx: 2, sy: 0.5, rot: 90, x: 0.1, y: -0.2 }), 'translate(10%, -20%) rotate(90deg) scale(2, 0.5)');
  assert.equal(transformCss(null), 'translate(0%, 0%) rotate(0deg) scale(1, 1)');
});
test('o principal (CommonJS) carrega o mesmo módulo com require', () => {
  const require = createRequire(import.meta.url);
  assert.equal(require('../src/common/transform.mjs').cleanTransform, cleanTransform);
});

test('fitToCover: Inteira e Esticar viram o ajuste equivalente sobre Preencher', () => {
  // imagem 1000×500 numa tela 1920×1080: Preencher usa 2,16; Inteira 1,92 → 1,92/2,16 = 0,889
  assert.deepEqual(fitToCover('contain', 1000, 500, 1920, 1080, null), { sx: 0.889, sy: 0.889, rot: 0, x: 0, y: 0 });
  // Esticar: largura 1,92/2,16 e altura 2,16/2,16; o ajuste anterior (giro, posição, esticado) é mantido
  assert.deepEqual(fitToCover('fill', 1000, 500, 1920, 1080, { sx: 2, rot: 30, x: 0.1 }), { sx: 1.778, sy: 1, rot: 30, x: 0.1, y: 0 });
  // já em Preencher, ou sem tamanho da mídia: nada muda
  assert.deepEqual(fitToCover('cover', 1000, 500, 1920, 1080, { sx: 1.5 }), cleanTransform({ sx: 1.5 }));
  assert.deepEqual(fitToCover('contain', 0, 0, 1920, 1080, null), { ...DEFAULT_TRANSFORM });
});

test('fitScale: preencher e imagem inteira, também girada', () => {
  assert.equal(fitScale(300, 100, 1, 1), 1);
  assert.ok(Math.abs(fitScale(300, 100, 1, 1, 0, true) - 1 / 3) < 1e-9);
  // 16:9 numa tela 16:9, de lado: precisa crescer 16/9 para cobrir e encolher 9/16 para caber
  assert.ok(Math.abs(fitScale(1600, 900, 16, 9, 90) - 16 / 9) < 1e-9);
  assert.ok(Math.abs(fitScale(1600, 900, 16, 9, 90, true) - 9 / 16) < 1e-9);
});
test('clampPan: alcança a ponta da imagem, sem deixar sobra', () => {
  assert.deepEqual(clampPan({ x: 9, y: 9 }, 300, 100, 1, 1), { sx: 1, sy: 1, rot: 0, x: 1, y: 0 });
  assert.equal(clampPan({ x: 9, sx: 2, sy: 2 }, 300, 100, 1, 1).x, 2.5);
  assert.deepEqual(clampPan({ x: 9, y: 9, rot: 90 }, 300, 100, 1, 1), { sx: 1, sy: 1, rot: 90, x: 0, y: 1 });
  // menor que a tela: anda dentro dela
  assert.equal(clampPan({ y: -9, sx: 0.5, sy: 0.5 }, 100, 100, 1, 1).y, -0.25);
});
