'use strict';
// Mídia que já vem com o app (build/biblioteca-inicial → resources/biblioteca-inicial, uma pasta por prateleira).
// 26.12.10: não entra mais sozinha na biblioteca (eram cópias de ~110 MB em %APPDATA%): fica "para instalar", como os
// efeitos do Descobrir. Instalar copia para a biblioteca; excluir da biblioteca devolve o item à lista.
// Instalado = a biblioteca tem o mesmo conteúdo (contentId, SHA-256) nesta prateleira — vale também para quem já
// recebeu esses arquivos nas versões que copiavam tudo na primeira abertura.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { accepts, scopeOf, kindOf, contentId } = require('./library');

/**
 * deps: { dir: pasta da mídia do app, thumbDir, store, setConfig, library, nativeImage, deleteFiles (app instalado:
 *         "Excluir do app" apaga o arquivo; no desenvolvimento a pasta é o repositório e ele só fica escondido) }
 */
function createStarterMedia({ dir, thumbDir, store, setConfig, library, nativeImage, deleteFiles }) {
  function names() { try { return JSON.parse(fs.readFileSync(path.join(dir, 'nomes.json'), 'utf8')); } catch { return {}; } }
  // v2.11: texto curto mostrado no popup de informações (clicar no cartão fora do botão Instalar)
  function descriptions() { try { return JSON.parse(fs.readFileSync(path.join(dir, 'descricoes.json'), 'utf8')); } catch { return {}; } }
  /** Arquivos da prateleira que vêm com o app: [{ key, file, ext, size, mtime }]. */
  function files(scope) {
    const sub = path.join(dir, scope);
    if (!fs.existsSync(sub)) return [];
    return fs.readdirSync(sub).sort().map(f => {
      const file = path.join(sub, f), ext = path.extname(f).toLowerCase();
      if (!accepts(scope, ext)) return null;
      const st = fs.statSync(file);
      return { key: `${scope}/${f}`, file, ext, size: st.size, mtime: st.mtimeMs };
    }).filter(Boolean);
  }
  const find = (key, scope) => (scopeOf(scope) && files(scope).find(x => x.key === key)) || null;
  /** id que o arquivo teria na biblioteca, guardado para não ler 60 MB a cada abertura da aba. */
  async function idOf(f) {
    const c = (store.get('starterIds') || {})[f.key];
    if (c && c.size === f.size && c.mtime === f.mtime) return c.id;
    const id = await contentId(f.file);
    store.set('starterIds', { ...(store.get('starterIds') || {}), [f.key]: { id, size: f.size, mtime: f.mtime } });
    return id;
  }
  async function thumb(f, id) {
    const out = path.join(thumbDir, id + '.png');
    if (!fs.existsSync(out)) {
      try {
        const img = await nativeImage.createThumbnailFromPath(f.file, { width: 320, height: 320 });
        if (img.isEmpty()) return null;
        fs.mkdirSync(thumbDir, { recursive: true });
        fs.writeFileSync(out, img.toPNG());
      } catch { return null; }
    }
    return pathToFileURL(out).href;
  }
  const removed = () => store.get('starterRemoved') || [];

  return {
    /** O que ainda dá para instalar nesta prateleira: { items: [{ key, name, kind, size, thumb }], removed: n }. */
    async list(scope) {
      if (!scopeOf(scope)) return { items: [], removed: 0 };
      const nice = names(), about = descriptions(), out = [], gone = new Set(removed());
      for (const f of files(scope)) {
        if (gone.has(f.key)) continue;
        try {
          const id = await idOf(f), have = library.get(id);
          if (have && library.inScope(have, scope)) continue;
          out.push({ key: f.key, name: nice[f.key] || path.basename(f.file, f.ext), kind: kindOf(f.ext), size: f.size, thumb: await thumb(f, id),
            ext: f.ext.slice(1).toUpperCase(), description: about[f.key] || '', url: pathToFileURL(f.file).href });
        } catch (e) { console.error('Biblioteca (para instalar):', f.key, e); }
      }
      return { items: out, removed: [...gone].filter(k => k.startsWith(scope + '/')).length };
    },
    /**
     * 26.12.14 "Excluir do app": a mídia some de "Para instalar". No app instalado o arquivo também é apagado (libera
     * espaço); a chave fica guardada para uma atualização, que traz o arquivo de volta, não o mostrar de novo.
     */
    remove(key, scope) {
      const f = find(key, scope);
      if (!f) return false;
      setConfig('starterRemoved', [...new Set([...removed(), key])]);
      if (deleteFiles) { try { fs.rmSync(f.file, { force: true }); } catch {} } // pasta protegida: fica só escondida
      const id = (store.get('starterIds') || {})[key]?.id;
      if (id) { try { fs.rmSync(path.join(thumbDir, id + '.png'), { force: true }); } catch {} }
      return true;
    },
    /** Volta a mostrar os excluídos desta prateleira (os apagados só voltam com a próxima atualização do app). */
    restore(scope) {
      if (!scopeOf(scope)) return 0;
      const all = removed(), keep = all.filter(k => !k.startsWith(scope + '/'));
      setConfig('starterRemoved', keep);
      return all.length - keep.length;
    },
    /** Copia para a biblioteca. Devolve { ok, id } (quem chama junta a lista da prateleira). */
    async install(key, scope) {
      const f = find(key, scope);
      if (!f) return { ok: false };
      const r = await library.add([f.file], scope);
      const id = r.added[0] || r.duplicates[0], it = id && library.get(id);
      const nice = names()[key];
      // nome bonito só no item recém-copiado (um arquivo igual que o usuário já tinha mantém o nome dele)
      if (it && nice && it.name === path.basename(f.file, f.ext)) library.rename(it.id, nice);
      return { ok: !!it, id: id || null };
    }
  };
}

module.exports = { createStarterMedia };
