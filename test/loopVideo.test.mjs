// Virada do loop do papel de parede (src/wallpaper/loopVideo.mjs): as contas de quando trocar de vídeo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isTurn, videoEnd } from '../src/wallpaper/loopVideo.mjs';

test('isTurn: troca um vsync antes do fim, para aparecer na hora certa', () => {
  assert.equal(isTurn(1000, 1034), false);
  assert.equal(isTurn(1000, 1016), true);
  assert.equal(isTurn(1000, 990), true); // atrasado: troca já
});

test('videoEnd: som mais comprido que a imagem só conta quando duas voltas coincidem', () => {
  const step = 1 / 30;
  assert.equal(videoEnd(8.5, [], step), 8.5);
  assert.equal(videoEnd(8.5, [7.967], step), 8.5);
  assert.equal(videoEnd(8.5, [5.2, 7.967], step), 8.5);
  assert.ok(Math.abs(videoEnd(8.5, [7.967, 7.967], step) - 8) < 0.001);
  assert.equal(videoEnd(8, [7.967, 7.967], step), 8); // sem som: o fim é a duração
});
