import test from 'node:test';
import assert from 'node:assert/strict';
import { writes } from './_setup.mjs';
const { app } = await import('../src/renderer/js/state.js');
const L = await import('../src/renderer/js/layoutModel.js');

function freshStore() {
  app.store = { globalBrightness: 100, devices: {}, layouts: { current: 'Padrão', list: { 'Padrão': { brightness: 100, items: {} } } } };
  writes.length = 0;
}
const item = (over = {}) => ({ key: 'k', w: 4, h: 2, leds: [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1]], ...over });

test('componentKey', () => { assert.equal(L.componentKey('dev', 2, 'id'), 'dev::ch::2::id'); });

test('itemTransform: cria com padrões, respeita posição e escala do plugin e grava', () => {
  freshStore();
  const t = L.itemTransform(item({ defaultPosition: [10, 20], defaultScale: 5 }));
  assert.deepEqual(t, { x: 10, y: 20, scale: 5, rotation: 0, invertX: false, invertY: false, hidden: false, z: 0 });
  assert.equal(L.itemTransform(item()), t); // segunda vez devolve o mesmo
  assert.ok(writes.some(([p]) => p === 'layouts.working'));
  const auto = L.itemTransform(item({ key: 'a', autoPlace: { x: 1, y: 2, scale: 3 } }));
  assert.deepEqual(auto, { x: 1, y: 2, scale: 3, rotation: 0, invertX: false, invertY: false, hidden: false, z: 0 });
});

test('geometria: LED local, espelhamento, ida e volta ao canvas com rotação', () => {
  const it = item();
  const t = { x: 50, y: 40, scale: 10, rotation: 30, invertX: true, invertY: false };
  assert.deepEqual(L.ledLocal(it, t, 0, 0), [35, 5]);
  for (let i = 0; i < it.leds.length; i++) {
    const c = L.ledIndexToCanvas(it, t, i);
    const back = L.canvasToLocal(it, t, c);
    const loc = L.ledLocalAt(it, t, i);
    assert.ok(Math.abs(back[0] - loc[0]) < 1e-9 && Math.abs(back[1] - loc[1]) < 1e-9);
  }
  const b = L.itemBounds(it, { ...t, rotation: 0 });
  assert.deepEqual(b, { x: 50, y: 40, w: 40, h: 20 });
});

test('forma livre: caminho, caixa, cobrinha e régua', () => {
  const it = item({ snake: true, w: 4, h: 1, leds: [[0, 0], [1, 0], [2, 0], [3, 0]] });
  const t = { x: 0, y: 0, scale: 2, rotation: 0 };
  assert.equal(L.hasPath(it, t), false);
  t.path = L.defaultPath(it, t);
  assert.deepEqual(t.path, [[0, 0], [1, 0], [2, 0], [3, 0]]);
  assert.equal(L.hasPath(it, t), true);
  assert.deepEqual(L.localBox(it, t), { x0: 0, y0: 0, x1: 8, y1: 2 });
  const moved = L.snakeTo(t.path, true, [0, 2]);
  assert.deepEqual(moved[0], [0, 2]);
  assert.equal(moved.length, 4);
  assert.equal(L.pathOverlaps(moved), false);
  assert.equal(L.pathOverlaps([[0, 0], [0, 0]]), true);
  // cobrinha não atravessa o próprio corpo
  const loop = L.snakeTo([[1, 0], [0, 0], [0, 1], [1, 1], [2, 1]], true, [1, 5]);
  assert.equal(L.pathOverlaps(loop), false);
  const bent = [[0, 0], [1, 0], [1, 1], [1, 2], [2, 2]];
  const st = L.straightenRange(bent, 0, 4);
  assert.equal(st.length, 5);
  assert.equal(L.pathOverlaps(st), false);
  assert.ok(st.every(p => p[1] === st[0][1]) || st.every(p => p[0] === st[0][0]));
  assert.equal(L.straightenRange(bent, 2, 2), bent);
});

test('autoArrange: tudo dentro do canvas, sem sobrepor', () => {
  freshStore();
  const items = [item({ key: 'a', w: 22, h: 6 }), item({ key: 'b', w: 6, h: 1 }), item({ key: 'c', w: 1, h: 1, kind: 'component' })];
  assert.equal(L.autoArrange(items), true);
  const W = L.working().items;
  const box = k => { const it = items.find(i => i.key === k), t = W[k]; return [t.x, t.y, t.x + it.w * t.scale, t.y + it.h * t.scale]; };
  const boxes = ['a', 'b', 'c'].map(box);
  for (const [x0, y0, x1, y1] of boxes) assert.ok(x0 >= 0 && y0 >= 0 && x1 <= 320 && y1 <= 200);
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    assert.ok(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], `${i}×${j}`);
  }
});

test('layouts: sujo, salvar, salvar como, carregar, novo, excluir o último', () => {
  freshStore();
  assert.equal(L.isDirty(), false);
  L.setLayoutBrightness(50);
  assert.equal(L.layoutBrightness(), 50);
  assert.equal(L.isDirty(), true);
  L.saveLayout();
  assert.equal(L.isDirty(), false);
  L.saveLayout('Outro');
  assert.deepEqual(L.layoutNames(), ['Padrão', 'Outro']);
  assert.equal(app.store.layouts.current, 'Outro');
  L.newLayout('Vazio');
  assert.equal(L.layoutBrightness(), 100);
  L.loadLayout('Padrão');
  assert.equal(L.layoutBrightness(), 50);
  L.loadLayout('nao-existe');
  assert.equal(app.store.layouts.current, 'Padrão');
  for (const n of L.layoutNames()) L.deleteLayout(n);
  assert.deepEqual(L.layoutNames(), ['Padrão']);
  assert.equal(app.store.layouts.current, 'Padrão');
});

test('brilho geral: teto de 125%, arrastar só na memória, soltar grava', () => {
  freshStore();
  assert.equal(L.MAX_BRIGHTNESS, 125);
  L.setGlobalBrightness(120);
  assert.equal(L.globalBrightness(), 120);
  assert.equal(writes.length, 0);
  L.setGlobalBrightness(125, { persist: true });
  assert.deepEqual(writes.at(-1), ['globalBrightness', 125]);
});
