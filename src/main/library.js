'use strict';
// Biblioteca de mídia do Alado: imagens, GIFs e vídeos usados pelo papel de parede e pela tela do watercooler.
// Os arquivos são COPIADOS para %APPDATA%\Alado\biblioteca (apagar ou mover o original não afeta o app) com o nome
// pelo conteúdo (SHA-256): importar o mesmo arquivo de novo não duplica. O índice (biblioteca.json) guarda o nome
// original, o tipo, o tamanho e a data. Quem usa um arquivo guarda o caminho dele dentro da biblioteca.
// Prateleiras (2.1): cada item diz em quais abas aparece (scopes: 'wallpaper' e/ou 'cooler'). A aba Papel de Parede só
// mostra os seus e a aba Liquid Cooler os dela; o arquivo só é apagado do disco quando sai da última prateleira.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { samePath, readJson, writeJson } = require('../common/files');
const { cleanTransform } = require('../common/transform.mjs');

const VIDEO = ['.mp4', '.webm', '.mov', '.m4v'];
const ANIMATED = ['.gif', '.webp', '.apng'];
const STILL = ['.png', '.jpg', '.jpeg', '.bmp'];
const EXTS = [...VIDEO, ...ANIMATED, ...STILL];
const SCOPES = ['wallpaper', 'cooler'];
/** Prateleira válida, ou undefined (= a biblioteca inteira). */
const scopeOf = s => (SCOPES.includes(s) ? s : undefined);
// tipo mostrado na biblioteca (WebP/APNG podem ser parados; contam como "animada" para o filtro)
const kindOf = ext => (VIDEO.includes(ext) ? 'video' : ANIMATED.includes(ext) ? 'animated' : 'image');
/** O que cada prateleira aceita: a tela do watercooler não toca vídeo. */
const accepts = (scope, ext) => EXTS.includes(ext) && !(scope === 'cooler' && VIDEO.includes(ext));
/** Vídeo em contêiner MP4 (o que o app sabe ler e o Windows sabe reduzir para a resolução do monitor). */
const isMp4 = ext => ['.mp4', '.mov', '.m4v'].includes(ext);

/** id de um arquivo na biblioteca: os 24 primeiros caracteres do SHA-256 do conteúdo (também usado pela mídia que
 *  vem com o app, src/main/starterMedia.js, para saber se ela já está instalada). */
function contentId(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex').slice(0, 24)));
  });
}

class Library {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'biblioteca');
    this.thumbDir = path.join(this.dir, 'miniaturas');
    this.indexFile = path.join(this.dir, 'biblioteca.json');
    fs.mkdirSync(this.thumbDir, { recursive: true });
    this.items = this.load();
    this.queue = Promise.resolve(); // uma importação por vez (o índice é lido e regravado)
  }

  load() {
    const list = readJson(this.indexFile, []);
    // arquivo apagado por fora: some da lista em vez de aparecer quebrado
    return Array.isArray(list) ? list.filter(i => fs.existsSync(this.fileOf(i))) : [];
  }
  save() { writeJson(this.indexFile, this.items, 1); }

  fileOf(item) { return path.join(this.dir, item.id + item.ext); }
  thumbOf(item) { return path.join(this.thumbDir, item.id + '.png'); }
  get(id) { return this.items.find(i => i.id === id) || null; }
  /** Item da biblioteca que corresponde a um caminho (de quem usa: papel de parede, cooler), ou null. */
  byPath(file) {
    return (file && this.items.find(i => samePath(this.fileOf(i), file))) || null;
  }
  isInside(file) { return !!file && path.resolve(file).toLowerCase().startsWith(path.resolve(this.dir).toLowerCase() + path.sep); }

  /** Lista para a janela: com URLs file:// do arquivo e da miniatura (se já gerada). Numa prateleira, os usados
   *  por último vêm primeiro (usedAt); depois os mais novos. */
  list(scope) {
    return this.items.filter(i => !scope || this.inScope(i, scope)).map(i => {
      const thumb = this.thumbOf(i);
      // canGoTo: prateleiras que aceitam o item (a tela decide se oferece "Mover para…" sem repetir a regra)
      return { ...i, url: pathToFileURL(this.fileOf(i)).href, thumb: fs.existsSync(thumb) ? pathToFileURL(thumb).href : null, canGoTo: SCOPES.filter(s => accepts(s, i.ext)) };
    }).sort((a, b) => (scope ? (b.usedAt?.[scope] || 0) - (a.usedAt?.[scope] || 0) : 0) || b.addedAt - a.addedAt);
  }
  totalBytes(scope) { return this.items.filter(i => !scope || this.inScope(i, scope)).reduce((a, i) => a + (i.size || 0), 0); }
  inScope(item, scope) { return Array.isArray(item.scopes) && item.scopes.includes(scope); }
  /** Itens de antes das prateleiras: decide uma vez (fn devolve a lista de prateleiras do item) e grava. */
  assignScopes(fn) {
    let changed = false;
    for (const i of this.items) if (!Array.isArray(i.scopes) || !i.scopes.length) { i.scopes = fn(i); changed = true; }
    if (changed) this.save();
  }
  /** Põe ou tira um item de uma prateleira (sem apagar o arquivo). */
  setScope(id, scope, on) {
    const item = this.get(id);
    if (!item || !SCOPES.includes(scope) || (on && !accepts(scope, item.ext))) return false;
    const set = new Set(item.scopes || []);
    if (on) set.add(scope); else set.delete(scope);
    if (!set.size) return false; // sem prateleira nenhuma o item sumiria: para isso existe remove()
    item.scopes = SCOPES.filter(s => set.has(s));
    this.save();
    return true;
  }

  /**
   * Copia arquivos para a biblioteca. Devolve { added: [id], duplicates: [id], skipped: [{ file, reason }] }.
   * reason: 'type' (formato não suportado) | 'missing' | 'error'.
   */
  add(files, scope, opts) {
    const run = this.queue.then(() => this.addNow(files, scopeOf(scope) || 'wallpaper', opts));
    this.queue = run.catch(() => {});
    return run;
  }
  /** link: o arquivo é do próprio app e nunca muda, então basta outro nome para ele (hardlink), sem ocupar o disco duas
   *  vezes. Em outro disco, ou sem permissão, copia. */
  async bringIn(file, dest, link) {
    if (link) {
      await fs.promises.rm(dest, { force: true }); // sobra fora do índice
      try { return await fs.promises.link(file, dest); } catch {}
    }
    await fs.promises.copyFile(file, dest);
  }
  async addNow(files, scope, { link = false } = {}) {
    const out = { added: [], duplicates: [], skipped: [] };
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (!accepts(scope, ext)) { out.skipped.push({ file, reason: 'type' }); continue; }
      try {
        const st = await fs.promises.stat(file);
        if (!st.isFile()) { out.skipped.push({ file, reason: 'missing' }); continue; }
        const id = await contentId(file);
        const have = this.get(id);
        if (have) { // mesmo conteúdo já está aqui: só aparece também nesta prateleira
          if (this.inScope(have, scope)) out.duplicates.push(id);
          else { have.scopes = SCOPES.filter(s => s === scope || this.inScope(have, s)); this.save(); out.added.push(id); }
          continue;
        }
        const item = { id, ext, name: path.basename(file, path.extname(file)), kind: kindOf(ext), size: st.size, addedAt: Date.now(), scopes: [scope] };
        await this.bringIn(file, this.fileOf(item), link);
        this.items.push(item);
        this.save();
        out.added.push(id);
      } catch { out.skipped.push({ file, reason: 'error' }); }
    }
    return out;
  }

  /** Miniatura (PNG em data URL, feita pelo Windows: main.js, library:thumb): imagens animadas aparecem paradas na grade (não gastam CPU). */
  saveThumb(id, dataUrl) {
    const item = this.get(id);
    const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl || '');
    if (!item || !m) return null;
    fs.writeFileSync(this.thumbOf(item), Buffer.from(m[1], 'base64'));
    return pathToFileURL(this.thumbOf(item)).href;
  }

  /** Marca o item como usado agora numa prateleira: a aba mostra os usados por último primeiro. */
  touch(id, scope) {
    const item = this.get(id);
    if (!item || !SCOPES.includes(scope)) return false;
    item.usedAt = { ...item.usedAt, [scope]: Date.now() };
    this.save();
    return true;
  }

  /** Guarda o recorte (ajuste da prévia) escolhido para o item numa prateleira: trocar de imagem e voltar não o perde. */
  setCrop(id, scope, transform) {
    const item = this.get(id);
    if (!item || !SCOPES.includes(scope)) return false;
    item.crop = { ...item.crop, [scope]: cleanTransform(transform) };
    this.save();
    return true;
  }

  rename(id, name) {
    const item = this.get(id);
    if (!item || !String(name || '').trim()) return false;
    item.name = String(name).trim().slice(0, 120);
    this.save();
    return true;
  }

  /** Apaga o arquivo e a miniatura. Quem chama confere antes se ele está em uso. */
  remove(id) {
    const item = this.get(id);
    if (!item) return false;
    fs.rmSync(this.fileOf(item), { force: true }); // em uso por outro programa: lança, e o item continua na lista
    try { fs.rmSync(this.thumbOf(item), { force: true }); } catch {}
    this.items = this.items.filter(i => i !== item);
    this.save();
    return true;
  }
}

module.exports = { Library, EXTS, scopeOf, accepts, isMp4, kindOf, contentId };
