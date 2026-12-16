'use strict';
// Efeitos do pacote corrigidos numa versão nova chegam às cópias já instaladas, sem tocar nas alteradas pela pessoa.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Explore } = require('../src/main/explore');
const tmp = require('./_tmp');

const OLD = '<canvas></canvas>\n<script>1</script>\n', NEW = '<canvas></canvas>\n<script>2</script>\n';

function setup(t, content) {
  const dir = tmp(t), bundledDir = path.join(dir, 'pacote'), user = path.join(dir, 'Effects');
  fs.mkdirSync(bundledDir); fs.mkdirSync(user);
  fs.writeFileSync(path.join(bundledDir, 'x.html'), NEW);
  fs.writeFileSync(path.join(bundledDir, 'index.json'), JSON.stringify({ effects: [{ id: 'x', name: 'X', file: 'x.html', version: '1.1.0', replaces: [crypto.createHash('sha1').update(OLD).digest('hex')] }] }));
  const ex = new Explore({ dataDir: path.join(dir, 'dados'), bundledDir });
  const file = path.join(user, 'X.html');
  if (content != null) fs.writeFileSync(file, content);
  return { ex, file, user };
}

test('cópia instalada idêntica à versão antiga é atualizada uma vez', t => {
  const { ex, file } = setup(t, OLD.replace(/\n/g, '\r\n'));
  ex.saveInstalled({ 'extras::x': { file, version: '1.0.0' } });
  assert.deepEqual(ex.refreshExtras(), [file]);
  assert.equal(fs.readFileSync(file, 'utf8'), NEW);
  assert.equal(ex.installed()['extras::x'].version, '1.1.0');
  assert.deepEqual(ex.refreshExtras(), []);
});

test('cópia alterada pela pessoa, ou apagada, fica como está', t => {
  const mine = OLD + '<!-- meu -->', { ex, file } = setup(t, mine);
  ex.saveInstalled({ 'extras::x': { file, version: '1.0.0' } });
  assert.deepEqual(ex.refreshExtras(), []);
  assert.equal(fs.readFileSync(file, 'utf8'), mine);
  fs.rmSync(file);
  assert.deepEqual(ex.refreshExtras(), []);
  assert.ok(!fs.existsSync(file));
});

test('dados do app apagados: a cópia de uma versão antiga do pacote também volta ao Descobrir', t => {
  const { ex, file, user } = setup(t, OLD);
  assert.deepEqual(ex.releaseLeftoverExtras(user), [file]);
});
