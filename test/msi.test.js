'use strict';
// Placas-mãe MSI (plugins/MSI_Mystic_Light.js), sem hardware: uma placa simulada de cada geração.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { PluginInstance, probePlugin } = require('../src/engine/pluginHost');
const FILE = path.join(__dirname, '..', 'plugins', 'MSI_Mystic_Light.js');

/** size: tamanho do relatório 0x52 que a placa devolve (0 = não responde a ele). */
function board({ vid = 0x1462, pid, serial = '', name = 'X', size = 185, has50 = false, fw = 0x15, leds = {} }) {
  const out = [], writes = [];
  let answer = null;
  const io = {
    failures: 0, close() {}, pause() {},
    write(b) { writes.push([...b]); answer = new Array(64).fill(0); answer[0] = 1; answer[1] = 0x5A; if (b[1] === 0xB0) answer[2] = fw; return b.length; },
    read() { const r = answer; answer = null; return r; },
    sendFeature(b) { out.push([...b]); return b.length; },
    getFeature(id) { const n = id === 0x52 ? size : id === 0x50 && has50 ? 290 : 0; if (!n) return null; const r = new Array(n).fill(0xEE); r[0] = id; return r; }
  };
  const ep = { path: 'p', vendor_id: vid, product_id: pid, serial_number: serial, interface: 0, usage: 0, usage_page: 1 };
  const inst = new PluginInstance({ file: FILE, io, endpoint: ep, endpoints: [ep], systemInfo: { motherboard: name, manufacturer: 'MSI' }, log() {} });
  const start = () => {
    inst.initialize();
    const st = inst.state, solid = (w, h, c) => ({ w, h, data: Uint8Array.from(Array.from({ length: w * h }, (_, i) => (typeof c === 'function' ? c(i) : c)).flat()) });
    inst.frame.device = solid(st.size[0], 1, i => [i + 1, 0, 0]);
    let k = 0;
    for (const n of st.subdevices.keys()) { const v = 101 + k++; inst.frame.subs[n] = solid(3, 3, [0, v, 0]); }
    for (const n of st.channels.keys()) inst.frame.channels[n] = Uint8Array.from(Array.from({ length: leds[n] ?? 10 }, (_, i) => [0, 0, i + 1]).flat());
    out.length = 0;
    inst.render();
    return inst;
  };
  return { inst, out, writes, start, valid: () => inst.call('Validate', ep) };
}
const meta = probePlugin(FILE, {});
const at = (r, i, n = 3) => r.slice(i, i + n);

test('MSI: todos os modelos da lista inicializam e nunca pedem para gravar na memória da placa', () => {
  assert.deepEqual(Array.from(meta.vendorId), [0x1462, 0x0DB0]);
  let ok = 0;
  for (const pid of meta.productIds) {
    for (const size of [162, 185]) {
      const b = board({ pid, size });
      if (!b.valid()) continue;
      let sentAtInit;
      try { b.inst.initialize(); sentAtInit = [...b.out]; } catch (e) { assert.match(e.message, /não respondeu como o esperado/); assert.equal(b.out.length, 0); continue; }
      b.start(); ok++;
      const id = pid.toString(16) + '/' + size;
      assert.ok(b.out.length > 0, id);
      for (const r of [...sentAtInit, ...b.out]) {
        assert.ok(r.every(v => Number.isInteger(v)), id);
        if (r[0] === 0x52) { assert.equal(r.length, size, id); assert.equal(r[size - 1], 0, id); }
        else { assert.equal(r[0], 0x53, id); assert.equal(r.length, 725, id); }
      }
      b.out.length = 0; b.inst.render();
      assert.equal(b.out.length, 0, id + ': quadro igual não é reenviado');
    }
  }
  assert.ok(ok >= 90, `só ${ok} modelos`);
});

test('MSI: modelo fora da lista, outra interface ou resposta de tamanho estranho: nada é escrito', () => {
  assert.equal(board({ pid: 0x7C42 }).valid(), false);
  assert.equal(board({ vid: 0x0DB0, pid: 0x7C91 }).valid(), false);
  for (const size of [0, 64, 112, 161, 170, 190]) {
    const b = board({ pid: 0x7C02, size });
    assert.throws(() => b.inst.initialize(), /nada foi alterado/);
    assert.equal(b.out.length + b.writes.length, 0);
  }
  // firmware antigo na B550 GAMING PLUS
  const old = board({ pid: 0x7C56, fw: 0x05 });
  assert.throws(() => old.inst.initialize(), /firmware/);
  assert.equal(old.out.length, 0);
});

test('MSI B450 TOMAHAWK MAX (por LED): tudo num relatório até 40 LEDs, separado acima disso', () => {
  const b = board({ pid: 0x7C02, name: 'B450 TOMAHAWK MAX (MS-7C02)' });
  b.start();
  assert.equal(b.inst.state.name, 'MSI B450 TOMAHAWK MAX');
  assert.deepEqual([...b.inst.state.subdevices.keys()], ['JRGB1', 'JRGB2']);
  assert.deepEqual([...b.inst.state.channels.keys()], ['JRAINBOW1', 'JRAINBOW2']);
  const [r] = b.out;
  assert.equal(b.out.length, 1);
  assert.deepEqual(at(r, 0, 5), [0x53, 0x25, 6, 0, 0]);
  const led = i => at(r, 5 + i * 3);
  assert.deepEqual(led(0), [1, 0, 0]); assert.deepEqual(led(5), [6, 0, 0]);
  assert.deepEqual(led(6), [0, 101, 0]); assert.deepEqual(led(7), [0, 102, 0]);
  assert.deepEqual(led(8), [0, 0, 1]); assert.deepEqual(led(17), [0, 0, 10]); assert.deepEqual(led(18), [0, 0, 0]);
  assert.deepEqual(led(48), [0, 0, 1]);
  const long = board({ pid: 0x7C02, leds: { JRAINBOW1: 120 } });
  long.start();
  assert.deepEqual(long.out.map(x => at(x, 0, 4)), [[0x52, 1, 0, 0], [0x53, 0x25, 4, 0], [0x53, 0x25, 4, 1], [0x53, 0x25, 6, 0]]);
  assert.deepEqual(at(long.out[1], 5 + 119 * 3), [0, 0, 120]);
  assert.equal(long.out[0][31], 0x25); assert.equal(long.out[0][41], 200); assert.equal(long.out[0][74 + 8], 0xB1);
});

test('MSI por zona: X570 e Z390, cada cor no lugar dela; ordem de cor e suspensão', () => {
  const x = board({ pid: 0x7C37 }); x.start();
  let [r] = x.out;
  assert.deepEqual(at(r, 85), [1, 0, 0]);
  assert.deepEqual(at(r, 135), [6, 0, 0]);
  assert.deepEqual(at(r, 2), [0, 101, 0]); assert.deepEqual(at(r, 175), [0, 102, 0]);
  assert.deepEqual(at(r, 32), [0, 103, 0]); assert.deepEqual(at(r, 43), [0, 104, 0]);
  x.out.length = 0; x.inst.setParam('headerOrder', 'GRB'); x.inst.render();
  assert.deepEqual(at(x.out[0], 2), [101, 0, 0]);
  x.out.length = 0; x.inst.shutdown(true);
  assert.ok(x.out[0].slice(85, 88).every(v => v === 0));
  const z = board({ pid: 0x7B17, size: 162 }); z.start(); [r] = z.out;
  assert.deepEqual(at(r, 42), [1, 0, 0]); assert.deepEqual(at(r, 52), [1, 0, 0]); assert.deepEqual(at(r, 62), [2, 0, 0]);
  assert.deepEqual(at(r, 152), [0, 102, 0]);
});

test('MSI nova (X870/B850): reconhecida pelo nome, configura os conectores e manda uma cor por LED', () => {
  const b = board({ vid: 0x0DB0, pid: 0x0076, serial: 'A02', name: 'MAG X870 TOMAHAWK WIFI (MS-7E51)', size: 0, has50: true });
  assert.ok(b.valid());
  b.inst.initialize();
  assert.equal(b.out.length, 1);
  const cfg = b.out[0];
  assert.equal(cfg.length, 290); assert.equal(cfg[0], 0x50); assert.equal(cfg[289], 0);
  assert.deepEqual([1, 17, 33, 49, 65, 145].map(i => cfg[i]), [9, 9, 9, 9, 0, 0]);
  assert.deepEqual(b.writes.map(w => w[1]), [0xBA, 0xBB, 0x84, 0x84, 0x84, 0x84]);
  b.start();
  const reports = b.out.filter(r => r[0] === 0x51);
  assert.deepEqual(reports.map(r => at(r, 0, 7)), [[0x51, 9, 4, 0, 0, 0, 10], [0x51, 9, 4, 1, 0, 0, 10], [0x51, 9, 4, 2, 0, 0, 10], [0x51, 9, 8, 0, 0, 0, 10]]);
  assert.ok(reports.every(r => r.length === 727));
  assert.deepEqual(at(reports[0], 7, 6), [0, 0, 1, 0, 0, 2]);
  assert.equal(board({ vid: 0x0DB0, pid: 0x0076, name: 'B999 (MS-7FFF)', size: 0, has50: true }).valid(), false);
});

test('MSI pelo número comum (0DB0:0076): o modelo vem do número de série ou do nome da placa', () => {
  for (const o of [{ serial: '7D75' }, { serial: '', name: 'MAG B650 TOMAHAWK WIFI (MS-7D75)' }]) {
    const b = board({ vid: 0x0DB0, pid: 0x0076, ...o });
    assert.ok(b.valid());
    b.start();
    assert.deepEqual([...b.inst.state.channels.keys()], ['JRAINBOW1', 'JRAINBOW2']);
  }
});
