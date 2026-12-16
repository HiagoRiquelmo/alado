'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tmp = require('./_tmp');
const { Store } = require('../src/main/store');
const { samePath, readJson, writeJson } = require('../src/common/files');

test('Store: padrões, mescla com o arquivo, caminho com ponto, gravação atômica', t => {
  const dir = tmp(t);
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

test('Store: valor de tipo errado no arquivo fica de fora; o resto vale', t => {
  const dir = tmp(t);
  const bad = { effectFolders: null, favorites: {}, ui: 'x', app: { language: 'en', gpu: 'sim' }, cooler: { image: 'C:/a.gif', brightness: null }, timer: { playlistId: 'p1' }, extra: 1 };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(bad));
  const s = new Store(dir);
  assert.deepEqual(s.get('effectFolders'), []);
  assert.deepEqual(s.get('favorites'), []);
  assert.equal(s.get('ui.theme'), 'preto');
  assert.equal(s.get('app.language'), 'en');
  assert.equal(s.get('app.gpu'), false);
  assert.equal(s.get('cooler.image'), 'C:/a.gif');
  assert.equal(s.get('cooler.brightness'), 100);
  assert.equal(s.get('timer.playlistId'), 'p1');
  assert.equal(s.get('extra'), 1);
});

test('Store: layout "Padrão" excluído não volta; config vazio continua com ele', t => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ layouts: { current: 'Meu', list: { Meu: { brightness: 80, items: {} } } } }));
  assert.deepEqual(Object.keys(new Store(dir).get('layouts.list')), ['Meu']);
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  assert.deepEqual(Object.keys(new Store(dir).get('layouts.list')), ['Padrão']);
});

test('Store: arquivo ilegível vira .corrompido e valem os padrões', t => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'config.json'), '{quebrado');
  const err = console.error; console.error = () => {};
  const s = new Store(dir);
  console.error = err;
  assert.equal(s.get('ui.theme'), 'preto');
  assert.ok(fs.existsSync(path.join(dir, 'config.json.corrompido')));
});

test('files: samePath, readJson com padrão, writeJson', t => {
  const dir = tmp(t);
  assert.equal(samePath('C:\\A\\b', 'c:/a/B'), true);
  assert.deepEqual(readJson(path.join(dir, 'nao.json'), { d: 1 }), { d: 1 });
  writeJson(path.join(dir, 'x.json'), { a: 1 });
  assert.deepEqual(readJson(path.join(dir, 'x.json'), null), { a: 1 });
});
