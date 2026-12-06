'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const engine = require('../src/engine/protocol');
const smbus = require('../src/smbus/protocol');
const dev = require('../src/engine/devices');
const { transformModule } = require('../src/engine/transform');

test('protocolo do motor: comandos do principal não são da janela', () => {
  for (const c of ['init', 'config', 'settings', 'frame', 'shutdown', 'resume']) assert.ok(!engine.UI_COMMANDS.includes(c), c);
  assert.ok(engine.STATE_MESSAGES.every(m => !engine.EVENT_MESSAGES.includes(m)));
  assert.equal(engine.WLED_MAX_LEDS, 4096);
});

test('auxiliar da RAM: nome da tarefa (compatibilidade) e linha de comando de ida e volta', () => {
  assert.equal(smbus.LEGACY_TASK, 'HydraflowMemoriaRGB');
  const a = smbus.taskName('C:\\Programs\\Alado\\Alado.exe');
  assert.match(a, /^HydraflowMemoriaRGB-[0-9a-f]{8}$/);
  assert.equal(smbus.taskName('c:\\programs\\alado\\ALADO.EXE'), a); // maiúsculas não importam
  const args = smbus.helperArgs(['C:\\app'], 'D:\\dados', true, 'C:\\pawnio.exe');
  const parsed = smbus.parseHelperArgs(['exe', ...args], 'X');
  assert.equal(parsed.dataDir, 'D:\\dados');
  assert.equal(parsed.register, true);
  assert.equal(parsed.installDriver, 'C:\\pawnio.exe');
  assert.equal(parsed.taskArgs, '"C:\\app" "--smbus-helper" "--data-dir=D:\\dados"'); // a tarefa não reinstala nem registra
  assert.equal(smbus.parseHelperArgs(['exe', 'outro'], 'X'), null);
  assert.equal(smbus.parseHelperArgs(['exe', '--smbus-helper'], 'X').dataDir, 'X');
  const p = smbus.helperPaths('D:\\d');
  assert.equal(p.connFile, path.join('D:\\d', 'smbus.json'));
});

test('peças comuns dos provedores', () => {
  assert.equal(dev.deviceId('wled', '192.168.0.5'), 'wled:192_168_0_5');
  assert.equal(dev.safeId('a b.c'), 'a_b_c');
  const d = dev.lineDescriptor({ name: 'Pente', ledNames: dev.ledNames(3), vertical: true });
  assert.deepEqual(d.size, [1, 3]);
  assert.deepEqual(d.ledPositions, [[0, 2], [0, 1], [0, 0]]);
  const frame = { w: 2, h: 1, data: [1, 2, 3, 4, 5, 6] };
  assert.deepEqual(dev.sampleLeds(frame, [[1, 0], [0, 0]]), [[4, 5, 6], [1, 2, 3]]);
  assert.deepEqual(dev.sampleLeds(null, [[0, 0]]), []);
  const rl = dev.rateLimit(33);
  assert.equal(rl(100), true); assert.equal(rl(120), false); assert.equal(rl(133), true);
  const ct = dev.changeTracker();
  assert.equal(ct.changed('a', [[1, 2, 3]]), true);
  assert.equal(ct.changed('a', [[1, 2, 3]]), false);
  ct.forget('a');
  assert.equal(ct.changed('a', [[1, 2, 3]]), true);
  const sent = [];
  const sh = dev.statusHolder((t, v) => sent.push([t, v]), 'ram', { ok: false });
  sh.set({ ok: false }); sh.set({ ok: true }); sh.set({ ok: true });
  assert.deepEqual(sent, [['ram', { ok: true }]]);
});

test('conversão de plugins ES para o contexto vm', () => {
  const src = `import { a, b as c } from "@SignalRGB/x";\nimport D from './d.js';\nimport * as E from "@Alado/e";\nexport function Name() { return 1; }\nexport const K = 2;\nexport default class Z {}\nconst q = 1; export { q as Q };`;
  const { code } = transformModule(src);
  assert.match(code, /const \{ a, b: c \} = __require\("@SignalRGB\/x"\);/);
  assert.match(code, /const D = __require\(".\/d.js"\).default \?\? __require\(".\/d.js"\);/);
  assert.match(code, /const E = __require\("@Alado\/e"\);/);
  const __exports = {};
  const __require = () => ({ a: 1, b: 2, default: 3 });
  new Function('__exports', '__require', code)(__exports, __require);
  assert.equal(__exports.Name(), 1);
  assert.equal(__exports.K, 2);
  assert.equal(__exports.Q, 1);
  assert.equal(typeof __exports.default, 'function');
});
