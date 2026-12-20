'use strict';
// Migrações de dados de versões antigas. Cada uma confere se ainda há algo a migrar e não faz nada se não houver;
// nenhuma impede o app de abrir (quem chama registra o erro e segue).
// Compatibilidade (não renomear): os nomes antigos do app ("RGB Studio", "Hydraflow") aparecem aqui de propósito —
// são as pastas, chaves e marcas que as instalações antigas deixaram no PC.
const fs = require('fs');
const path = require('path');

/** "RGB Studio" virou "Hydraflow": pasta em Documentos e dados do app. Roda antes de o store existir. */
function fromRgbStudio({ app, dataDir }) {
  try {
    const oldDocs = path.join(app.getPath('documents'), 'RGBStudio');
    const newDocs = path.join(app.getPath('documents'), 'Hydraflow');
    if (fs.existsSync(oldDocs) && !fs.existsSync(newDocs)) {
      fs.renameSync(oldDocs, newDocs);
      // efeitos obtidos antes da mudança de nome ainda citam o autor antigo
      const dir = path.join(newDocs, 'Effects');
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!/\.html?$/i.test(f)) continue;
        const p = path.join(dir, f);
        const text = fs.readFileSync(p, 'utf8');
        if (text.includes('<meta publisher="RGB Studio"')) fs.writeFileSync(p, text.replace('<meta publisher="RGB Studio"', '<meta publisher="Hydraflow"'));
      }
    }
    const oldData = path.join(app.getPath('appData'), 'RGB Studio');
    if (fs.existsSync(path.join(oldData, 'config.json')) && !fs.existsSync(path.join(dataDir, 'config.json'))) {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const item of ['config.json', 'thumbs', 'explore-installed.json', 'explore-cache']) {
        const src = path.join(oldData, item);
        if (fs.existsSync(src)) fs.cpSync(src, path.join(dataDir, item), { recursive: true });
      }
      // caminhos absolutos gravados com o nome antigo
      for (const f of ['config.json', 'explore-installed.json']) {
        const p = path.join(dataDir, f);
        if (!fs.existsSync(p)) continue;
        const text = fs.readFileSync(p, 'utf8').split(JSON.stringify(oldDocs).slice(1, -1)).join(JSON.stringify(newDocs).slice(1, -1));
        fs.writeFileSync(p, text);
      }
    }
  } catch (e) { console.error('Migração (RGB Studio):', e.message); }
}

/**
 * 26.12.6: "Hydraflow" virou "Alado". O nome do app muda a pasta de dados (%APPDATA%\Hydraflow → %APPDATA%\Alado) e a
 * de Documentos. Tudo é COPIADO uma vez (as pastas antigas não são apagadas nem alteradas: a pessoa apaga se quiser).
 * O instalador roda "Alado.exe --setup-ram" antes da primeira abertura e já cria um config.json novo (com a RAM
 * ativada): por isso a marca de "já migrou" é um arquivo próprio, e essa escolha nova vale.
 */
function fromHydraflow({ app, dataDir }) {
  try {
    const mark = path.join(dataDir, '.migrado-do-hydraflow');
    if (fs.existsSync(mark)) return;
    const oldDocs = path.join(app.getPath('documents'), 'Hydraflow');
    const newDocs = path.join(app.getPath('documents'), 'Alado');
    if (fs.existsSync(oldDocs) && !fs.existsSync(newDocs)) fs.cpSync(oldDocs, newDocs, { recursive: true });
    const oldData = path.join(app.getPath('appData'), 'Hydraflow');
    if (path.resolve(oldData).toLowerCase() !== path.resolve(dataDir).toLowerCase() && fs.existsSync(path.join(oldData, 'config.json'))) {
      fs.mkdirSync(dataDir, { recursive: true });
      const readCfg = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
      const fresh = readCfg(path.join(dataDir, 'config.json')); // o que o instalador acabou de gravar (se gravou)
      for (const item of ['config.json', 'biblioteca', 'thumbs', 'explore-installed.json', 'explore-cache', 'efeitos-recebidos', 'papel-de-parede-ajuste.json']) {
        const src = path.join(oldData, item);
        if (fs.existsSync(src)) fs.cpSync(src, path.join(dataDir, item), { recursive: true, force: true });
      }
      if (fs.existsSync(path.join(oldData, 'pawnio')) && !fs.existsSync(path.join(dataDir, 'pawnio'))) fs.cpSync(path.join(oldData, 'pawnio'), path.join(dataDir, 'pawnio'), { recursive: true });
      // caminhos absolutos gravados com o nome antigo (imagem do cooler, papel de parede, efeitos baixados)
      const esc = s => JSON.stringify(s).slice(1, -1);
      for (const f of ['config.json', 'explore-installed.json', 'papel-de-parede-ajuste.json', path.join('biblioteca', 'biblioteca.json')]) {
        const p = path.join(dataDir, f);
        if (!fs.existsSync(p)) continue;
        const text = fs.readFileSync(p, 'utf8').split(esc(oldData)).join(esc(dataDir)).split(esc(oldDocs)).join(esc(newDocs));
        fs.writeFileSync(p, text);
      }
      // a RAM que o instalador acabou de ativar continua ativada
      if (fresh) {
        const cfg = readCfg(path.join(dataDir, 'config.json'));
        if (cfg) {
          if (fresh.ram?.enabled) cfg.ram = { ...cfg.ram, enabled: true };
          fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2));
        }
      }
    }
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(mark, new Date().toISOString());
  } catch (e) { console.error('Migração (Hydraflow → Alado):', e.message); }
}

/**
 * Até a 0.9 o papel de parede guardava só o caminho dos arquivos escolhidos (sumiam se o original fosse movido) e o
 * cooler apontava para o arquivo original. Copia tudo para a biblioteca uma vez e passa a apontar para a cópia.
 * Os originais não são tocados.
 */
async function mediaToLibrary({ store, library }) {
  const w = store.get('wallpaper'), c = store.get('cooler');
  const outside = [...new Set([...(w.list || []), w.file, c.image].filter(f => f && !library.isInside(f) && fs.existsSync(f)))];
  if (!outside.length && !('list' in w)) return;
  const copyOf = {};
  for (const f of outside) {
    const r = await library.add([f], f === c.image && f !== w.file ? 'cooler' : 'wallpaper');
    const id = r.added[0] || r.duplicates[0];
    if (id) copyOf[f] = library.fileOf(library.get(id));
  }
  const next = { ...w, file: copyOf[w.file] || (w.file && fs.existsSync(w.file) ? w.file : null) };
  delete next.list;
  store.set('wallpaper', next);
  if (c.image && copyOf[c.image]) store.set('cooler.image', copyOf[c.image]);
}

/**
 * Até a 0.10 a id de uma fita WLED levava o IP com os pontos ("wled:192.168.0.5"); o store usa "." como separador de
 * caminho, então os ajustes dela nunca eram achados. Agora é "wled:192_168_0_5": a posição nos layouts acompanha.
 */
function wledIds({ store }) {
  const fix = items => {
    let changed = false;
    for (const id of Object.keys(items || {})) {
      if (!id.startsWith('wled:') || !id.includes('.')) continue;
      const to = id.replace(/[.\s]/g, '_');
      if (!(to in items)) items[to] = items[id];
      delete items[id];
      changed = true;
    }
    return changed;
  };
  const layouts = store.get('layouts');
  let changed = fix(layouts.working?.items);
  for (const l of Object.values(layouts.list || {})) changed = fix(l.items) || changed;
  if (changed) store.set('layouts', layouts);
}

/** Até a 26.12.4 a tela do cooler só girava de 90 em 90° (cooler.rotation). Agora o giro faz parte do ajuste da
 *  imagem (cooler.transform.rot, qualquer ângulo): o giro que já estava escolhido passa para lá. */
function coolerRotation({ store }) {
  const c = store.get('cooler');
  if (!c || !('rotation' in c)) return;
  const { rotation, ...rest } = c;
  if (rotation) rest.transform = { ...rest.transform, rot: ((rotation % 360) + 540) % 360 - 180 || 0 };
  store.set('cooler', rest);
}

/**
 * v2.8: na Ambientação, "Detalhe" deixou de ser lista (Uma cor só / Baixo / Médio / Alto) e virou barra de 1 a 100, e
 * "Suavização" deixou de ser ajuste. Converte o que estava salvo (ajustes e presets do efeito) para o mesmo ponto da
 * barra e tira a suavização guardada. A janela também aceita os nomes antigos (screenSource.js: detailValue).
 */
const SCREEN_FX = 'builtin:Basicos/Ambiente da Tela.html';
const OLD_DETAIL = { 'Uma cor só': 1, 'Baixo': 25, 'Médio': 50, 'Alto': 100 };
function screenDetail({ store }) {
  const fix = params => {
    if (!params || typeof params !== 'object') return false;
    let changed = false;
    if (typeof params.detail === 'string' && params.detail in OLD_DETAIL) { params.detail = OLD_DETAIL[params.detail]; changed = true; }
    if ('smoothing' in params) { delete params.smoothing; changed = true; }
    return changed;
  };
  const params = store.get('effectParams');
  if (fix(params?.[SCREEN_FX])) store.set('effectParams', params);
  const presets = store.get('presets');
  let changed = false;
  for (const p of Object.values(presets?.[SCREEN_FX] || {})) changed = fix(p) || changed;
  if (changed) store.set('presets', presets);
}

/** v2.19.5: mídias que vêm com o app mudaram de nome. Quem já as tinha na biblioteca recebe o nome novo, menos se a
 *  pessoa deu outro nome. (id: conteúdo do arquivo, ver library.js → contentId) */
const RENAMED = [
  ['afe2b5000974dc16e4dc060a', 'Anjo entre Nuvens e Raios Celestiais', 'Alado'],
  ['d69c00d80d6e8d76bf9a4ef2', 'Anjo Ascendendo entre Nuvens Douradas', 'Alado'],
  ['188d81fa7add608a5e1dea1e', 'waterfront-sem-marca', 'Noite Lo-fi no Cais']
];
function starterNames({ library }) {
  for (const [id, from, to] of RENAMED) if (library.get(id)?.name === from) library.rename(id, to);
}

module.exports = { starterNames, fromRgbStudio, fromHydraflow, mediaToLibrary, wledIds, coolerRotation, screenDetail };
