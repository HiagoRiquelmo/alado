'use strict';
// Pausa do papel de parede: quais monitores uma janela esconde (src/wallpaper/desktop.js, coverage).
const test = require('node:test');
const assert = require('node:assert/strict');
const { coverage } = require('../src/wallpaper/desktop');

const A = { x: 0, y: 0, width: 1920, height: 1080 }, B = { x: 1920, y: 0, width: 1920, height: 1080 };
const win = (rect, o = {}) => ({ rect, framed: true, zoomed: false, ...o });

test('tela cheia sem moldura esconde só o monitor dela', () => {
  const w = win([1920, 0, 3840, 1080], { framed: false });
  for (const mode of ['fullscreen', 'covered', 'window']) assert.deepEqual(coverage(w, [A, B], mode), [1]);
});

test('maximizada só conta em "covered", no monitor onde está', () => {
  const w = win([-8, -8, 1928, 1040], { zoomed: true });
  assert.deepEqual(coverage(w, [A, B], 'covered'), [0]);
  assert.deepEqual(coverage(w, [A, B], 'fullscreen'), []);
});

test('janela pequena não esconde nada', () => {
  for (const mode of ['fullscreen', 'covered', 'window']) assert.deepEqual(coverage(win([300, 200, 1100, 800]), [A, B], mode), []);
});

test('aviso de tela cheia do Windows vale no monitor da janela da frente, menos em "window"', () => {
  const w = win([100, 100, 900, 700]);
  assert.deepEqual(coverage(w, [A, B], 'fullscreen', true), [0]);
  assert.deepEqual(coverage(w, [A, B], 'window', true), []);
});
