'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tmp = require('./_tmp');
const { Library, contentId } = require('../src/main/library');
const { createStarterMedia } = require('../src/main/starterMedia');

function setup(t, { deleteFiles = false } = {}) {
  const root = tmp(t);
  const dir = path.join(root, 'inicial');
  fs.mkdirSync(path.join(dir, 'wallpaper'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'cooler'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'wallpaper', 'a.png'), 'AAA');
  fs.writeFileSync(path.join(dir, 'wallpaper', 'v.mp4'), 'VVV');
  fs.writeFileSync(path.join(dir, 'cooler', 'v.mp4'), 'VVV'); // vídeo não vale no cooler
  fs.writeFileSync(path.join(dir, 'nomes.json'), JSON.stringify({ 'wallpaper/a.png': 'Anjo' }));
  const data = {};
  const store = { get: k => data[k], set: (k, v) => { data[k] = v; } };
  const library = new Library(path.join(root, 'dados'));
  const nativeImage = { createThumbnailFromPath: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('png') }) };
  const sm = createStarterMedia({ dir, thumbDir: path.join(root, 'thumbs'), store, setConfig: store.set, library, nativeImage, deleteFiles });
  return { sm, library, data, dir };
}

test('contentId: 24 primeiros do SHA-256', async t => {
  const f = path.join(tmp(t), 'x');
  fs.writeFileSync(f, 'abc');
  assert.equal(await contentId(f), 'ba7816bf8f01cfea414140de');
});

test('starter: lista, instala com nome bonito, some da lista, exclui e restaura', async t => {
  const { sm, library, data, dir } = setup(t);
  let l = await sm.list('wallpaper');
  assert.deepEqual(l.items.map(i => i.name), ['Anjo', 'v']);
  assert.ok(l.items[0].thumb.startsWith('file:'));
  assert.deepEqual((await sm.list('cooler')).items, []);
  assert.deepEqual(await sm.list('outro'), { items: [], removed: 0 });
  assert.ok(data.starterIds['wallpaper/a.png'].id);
  const r = await sm.install('wallpaper/a.png', 'wallpaper');
  assert.equal(r.ok, true);
  assert.equal(library.get(r.id).name, 'Anjo');
  l = await sm.list('wallpaper');
  assert.deepEqual(l.items.map(i => i.key), ['wallpaper/v.mp4']);
  assert.deepEqual(await sm.install('nao/existe', 'wallpaper'), { ok: false });
  assert.equal(sm.remove('wallpaper/v.mp4', 'wallpaper'), true);
  assert.ok(fs.existsSync(path.join(dir, 'wallpaper', 'v.mp4'))); // desenvolvimento: só esconde
  l = await sm.list('wallpaper');
  assert.deepEqual(l, { items: [], removed: 1 });
  assert.equal(sm.remove('wallpaper/v.mp4', 'cooler'), false);
  assert.equal(sm.restore('wallpaper'), 1);
  assert.equal(sm.restore('outro'), 0);
  assert.equal((await sm.list('wallpaper')).items.length, 1);
});

test('starter: no app instalado "Excluir do app" apaga o arquivo', async t => {
  const { sm, library, dir } = setup(t, { deleteFiles: true });
  await sm.list('wallpaper');
  const { id } = await sm.install('wallpaper/v.mp4', 'wallpaper');
  assert.equal(sm.remove('wallpaper/v.mp4', 'wallpaper'), true);
  assert.equal(fs.existsSync(path.join(dir, 'wallpaper', 'v.mp4')), false);
  // quem já tinha instalado continua com o dele
  assert.equal(fs.readFileSync(library.fileOf(library.get(id)), 'utf8'), 'VVV');
});
