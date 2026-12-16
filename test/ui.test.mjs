import test from 'node:test';
import assert from 'node:assert/strict';
import './_setup.mjs';
const { matches } = await import('../src/renderer/js/ui.js');

test('busca: ignora maiúsculas, acentos e espaços nas pontas; vazia acha tudo', () => {
  assert.equal(matches('Cor Sólida', ' solida '), true);
  assert.equal(matches('Aurora', 'AURÓRA'), true);
  assert.equal(matches('Aurora', 'plasma'), false);
  assert.equal(matches('Aurora', '  '), true);
  assert.equal(matches(undefined, ''), true);
});
