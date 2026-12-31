'use strict';
// Arquivos do app no Windows: comparação de caminhos e JSON gravado sem risco de ficar pela metade.
const fs = require('fs');
const path = require('path');

/** Mesmo arquivo? O Windows não diferencia maiúsculas de minúsculas nos caminhos. */
const samePath = (a, b) => !!a && !!b && path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();

/**
 * Lê um JSON. Ausente: fallback. Ilegível: guarda o original como <arquivo>.bad (a próxima gravação o substituiria e
 * os dados sumiriam) e devolve fallback.
 */
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    console.error(`${path.basename(file)} ilegível, guardado como .bad:`, e.message);
    try { fs.renameSync(file, file + '.bad'); } catch {}
    return fallback;
  }
}

/** Grava num temporário e troca: o app fechando no meio não deixa o arquivo cortado. */
function writeJson(file, data, indent) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, indent));
  fs.renameSync(tmp, file);
}

module.exports = { samePath, readJson, writeJson };
