'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VideoFit, targetSize } = require('../src/main/videoFit');

const disp = (w, h, s = 1) => ({ bounds: { width: w, height: h }, scaleFactor: s });

test('targetSize: 4K num 1080p reduz; pequeno ou quase igual não', () => {
  assert.deepEqual(targetSize({ width: 3840, height: 2160 }, [disp(1920, 1080)], 'cover'), { width: 1920, height: 1080 });
  assert.equal(targetSize({ width: 1920, height: 1080 }, [disp(1920, 1080)], 'cover'), null);
  assert.equal(targetSize({ width: 2200, height: 1238 }, [disp(1920, 1080)], 'cover'), null); // ganho < 1,5×
  // escala do Windows e o maior monitor contam
  assert.equal(targetSize({ width: 3840, height: 2160 }, [disp(1920, 1080, 2)], 'cover'), null);
  assert.deepEqual(targetSize({ width: 3840, height: 2160 }, [disp(1280, 720), disp(1920, 1080)], 'cover'), { width: 1920, height: 1080 });
  // zoom do editor pede mais pixels
  assert.equal(targetSize({ width: 3840, height: 2160 }, [disp(1920, 1080)], 'cover', 2), null);
  // contain usa o menor lado; dimensões sempre pares
  const c = targetSize({ width: 4000, height: 1000 }, [disp(1920, 1080)], 'contain');
  assert.deepEqual(c, { width: 1920, height: 480 });
  const odd = targetSize({ width: 3841, height: 2161 }, [disp(1280, 720)], 'cover');
  assert.equal(odd.width % 2, 0); assert.equal(odd.height % 2, 0);
});

test('VideoFit.pick: original, cópia pronta, pendente, falhou', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alado-vf-'));
  const vf = new VideoFit(dir);
  vf.probe = () => ({ width: 3840, height: 2160, fps: 30, duration: 10 });
  const item = { id: 'abc', ext: '.mp4' };
  assert.deepEqual(vf.pick({ id: 'g', ext: '.gif' }, 'x.gif', [disp(1920, 1080)], 'cover'), { file: 'x.gif' });
  assert.deepEqual(vf.pick(null, 'x.mp4', [disp(1920, 1080)], 'cover'), { file: 'x.mp4' });
  const p = vf.pick(item, 'orig.mp4', [disp(1920, 1080)], 'cover');
  assert.equal(p.file, 'orig.mp4');
  assert.equal(p.pending.copy, path.join(dir, 'otimizados', 'abc-1920x1080.mp4'));
  vf.failed.add(p.pending.copy);
  assert.deepEqual(vf.pick(item, 'orig.mp4', [disp(1920, 1080)], 'cover'), { file: 'orig.mp4' });
  vf.failed.clear();
  fs.mkdirSync(path.join(dir, 'otimizados'), { recursive: true });
  fs.writeFileSync(p.pending.copy, '');
  assert.deepEqual(vf.pick(item, 'orig.mp4', [disp(1920, 1080)], 'cover'), { file: p.pending.copy });
  assert.deepEqual(vf.copiesOf('abc'), [p.pending.copy]);
  // arrumação: sobras parciais e cópias de itens que saíram somem
  fs.writeFileSync(path.join(dir, 'otimizados', 'parcial-abc.mp4'), '');
  fs.writeFileSync(path.join(dir, 'otimizados', 'zzz-1280x720.mp4'), '');
  vf.tidy(new Set(['abc']));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'otimizados')), ['abc-1920x1080.mp4']);
  vf.removeCopies('abc');
  assert.deepEqual(vf.copiesOf('abc'), []);
});
