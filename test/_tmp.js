'use strict';
// Pasta temporária de um teste, apagada quando ele termina.
const fs = require('fs');
const os = require('os');
const path = require('path');
module.exports = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alado-teste-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
};
