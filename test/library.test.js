'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tmp = require('./_tmp');
const { Library, scopeOf, accepts, isMp4, kindOf } = require('../src/main/library');

test('regras das prateleiras', () => {
  assert.equal(scopeOf('wallpaper'), 'wallpaper');
  assert.equal(scopeOf('cooler'), 'cooler');
  assert.equal(scopeOf('outro'), undefined);
  assert.equal(accepts('cooler', '.mp4'), false);
  assert.equal(accepts('cooler', '.gif'), true);
  assert.equal(accepts('wallpaper', '.mp4'), true);
  assert.equal(accepts('wallpaper', '.txt'), false);
  assert.equal(isMp4('.mov'), true);
  assert.equal(isMp4('.webm'), false);
  assert.equal(kindOf('.webm'), 'video');
  assert.equal(kindOf('.webp'), 'animated');
  assert.equal(kindOf('.jpg'), 'image');
});

test('Library: adicionar, duplicar, prateleiras, usados primeiro, renomear, remover', async t => {
  const data = tmp(t), src = tmp(t);
  const a = path.join(src, 'a.png'), b = path.join(src, 'b.gif'), v = path.join(src, 'v.mp4'), x = path.join(src, 'x.txt');
  fs.writeFileSync(a, 'AAA'); fs.writeFileSync(b, 'BBB'); fs.writeFileSync(v, 'VVV'); fs.writeFileSync(x, 'X');
  const lib = new Library(data);
  const r1 = await lib.add([a, b, x, path.join(src, 'sumiu.png')], 'wallpaper');
  assert.equal(r1.added.length, 2);
  assert.deepEqual(r1.skipped.map(s => s.reason).sort(), ['error', 'type']);
  const r2 = await lib.add([a], 'wallpaper');
  assert.equal(r2.duplicates.length, 1);
  // mesmo arquivo em outra prateleira: entra nela sem copiar de novo
  const r3 = await lib.add([a], 'cooler');
  assert.equal(r3.added.length, 1);
  assert.deepEqual(lib.get(r1.added[0]).scopes, ['wallpaper', 'cooler']);
  // cooler recusa vídeo
  const r4 = await lib.add([v], 'cooler');
  assert.equal(r4.skipped[0].reason, 'type');
  assert.equal(lib.list('cooler').length, 1);
  assert.equal(lib.list('wallpaper').length, 2);
  assert.ok(lib.list('wallpaper')[0].url.startsWith('file:'));
  // usado por último aparece primeiro
  const [idA, idB] = r1.added;
  lib.touch(idA, 'wallpaper');
  assert.equal(lib.list('wallpaper')[0].id, idA);
  // canGoTo: GIF vai às duas prateleiras
  assert.deepEqual(lib.list('wallpaper').find(i => i.id === idB).canGoTo, ['wallpaper', 'cooler']);
  // tirar da última prateleira não é permitido (para isso existe remove)
  assert.equal(lib.setScope(idB, 'wallpaper', false), false);
  assert.equal(lib.setScope(idB, 'cooler', true), true);
  assert.equal(lib.setScope(idB, 'wallpaper', false), true);
  assert.deepEqual(lib.get(idB).scopes, ['cooler']);
  assert.equal(lib.rename(idB, '   '), false);
  assert.equal(lib.rename(idB, '  Novo  '), true);
  assert.equal(lib.get(idB).name, 'Novo');
  assert.ok(lib.byPath(lib.fileOf(lib.get(idB))));
  assert.ok(lib.isInside(lib.fileOf(lib.get(idB))));
  assert.equal(lib.isInside(a), false);
  // reabrir lê o índice; arquivo apagado por fora some da lista
  fs.rmSync(lib.fileOf(lib.get(idA)));
  const again = new Library(data);
  assert.deepEqual(again.items.map(i => i.id), [idB]);
  assert.equal(again.remove(idB), true);
  assert.equal(again.items.length, 0);
  assert.equal(again.totalBytes(), 0);
});

test('Library: miniatura só aceita PNG em data URL', async t => {
  const dir = tmp(t), file = path.join(dir, 'x.png');
  fs.writeFileSync(file, 'AAA');
  const lib = new Library(path.join(dir, 'dados'));
  const [id] = (await lib.add([file], 'wallpaper')).added;
  assert.equal(lib.saveThumb(id, 'data:image/jpeg;base64,AAAA'), null);
  assert.ok(lib.saveThumb(id, 'data:image/png;base64,iVBORw0KGgo=').startsWith('file:'));
  assert.equal(lib.saveThumb('nao-existe', 'data:image/png;base64,AAAA'), null);
});
