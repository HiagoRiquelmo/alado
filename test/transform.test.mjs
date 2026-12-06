import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cleanTransform, transformCss, DEFAULT_TRANSFORM } from '../src/common/transform.mjs';

test('cleanTransform: vazio vira o padrão', () => {
  assert.deepEqual(cleanTransform(undefined), { ...DEFAULT_TRANSFORM });
  assert.deepEqual(cleanTransform({ sx: 'x', rot: null }), { sx: 1, sy: 1, rot: 0, x: 0, y: 0 });
});
test('cleanTransform: limites de escala e deslocamento', () => {
  assert.deepEqual(cleanTransform({ sx: 10, sy: 0.01, x: 5, y: -5 }), { sx: 4, sy: 0.2, rot: 0, x: 1, y: -1 });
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
