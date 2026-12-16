import test from 'node:test';
import assert from 'node:assert/strict';
import './_setup.mjs';
const { app } = await import('../src/renderer/js/state.js');
const pb = await import('../src/renderer/js/playback.js');

test('troca automática: limites do intervalo, valor inválido mantém o anterior, parar guarda a fila', () => {
  app.store = { timer: { active: false, intervalSec: 300, playlistId: null } };
  pb.configureTimer(1, 'p1');
  assert.deepEqual(app.store.timer, { active: false, intervalSec: 5, playlistId: 'p1' });
  pb.configureTimer(1e9, 'p1');
  assert.equal(app.store.timer.intervalSec, 86400);
  pb.configureTimer(NaN, 'p1');
  assert.equal(app.store.timer.intervalSec, 86400);
  pb.startTimer(60);
  assert.deepEqual(app.store.timer, { active: true, intervalSec: 60, playlistId: 'p1' });
  pb.stopTimer();
  assert.deepEqual(app.store.timer, { active: false, intervalSec: 60, playlistId: 'p1' });
});
