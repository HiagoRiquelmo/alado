'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');
const { samePath, readJson, writeJson } = require('../src/common/files');

test('Store: padrões, mescla com o arquivo, caminho com ponto, gravação atômica', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alado-store-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ui: { theme: 'branco' }, favorites: ['x'] }));
  const s = new Store(dir);
  assert.equal(s.get('ui.theme'), 'branco');
  assert.equal(s.get('ui.showLeds'), true); // padrão que o arquivo não tinha
  assert.deepEqual(s.get('favorites'), ['x']);
  assert.equal(s.get('globalBrightness'), 100);
  s.set('a.b.c', 1);
  assert.equal(s.get('a.b.c'), 1);
  s.set('a.b.c', undefined);
  assert.equal(s.get('a.b.c'), undefined);
  s.saveNow();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).ui.theme, 'branco');
  assert.equal(fs.existsSync(path.join(dir, 'config.json.tmp')), false);
});

test('Store: arquivo ilegível vira .corrompido e valem os padrões', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alado-store-'));
  fs.writeFileSync(path.join(dir, 'config.json'), '{quebrado');
  const err = console.error; console.error = () => {};
  const s = new Store(dir);
  console.error = err;
  assert.equal(s.get('ui.theme'), 'preto');
  assert.ok(fs.existsSync(path.join(dir, 'config.json.corrompido')));
});

test('files: samePath, readJson com padrão, writeJson', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alado-files-'));
  assert.equal(samePath('C:\\A\\b', 'c:/a/B'), true);
  assert.deepEqual(readJson(path.join(dir, 'nao.json'), { d: 1 }), { d: 1 });
  writeJson(path.join(dir, 'x.json'), { a: 1 });
  assert.deepEqual(readJson(path.join(dir, 'x.json'), null), { a: 1 });
});
