(() => {
  const o = {}, L = ['ação', 'Acao', 'acao', 'ACAO', 'zebra', 'Árvore', 'arvore', 'co-op', 'coop', 'item 10', 'item 2', 'ñ', 'n', 'ß', 'ss', '', ' ', 'é', 'e\u0301', '10', '9', 'Z', 'a', '_x', '#1', 'ç', 'c', '日本', 'я'];
  o.ordem = [...L].sort((a, b) => a.localeCompare(b));
  o.pares = L.map(a => L.map(b => a.localeCompare(b)).join());
  o.opcoes = [['pt-BR', { sensitivity: 'base' }], ['en', { sensitivity: 'accent' }], ['es', { sensitivity: 'case' }], ['es', undefined], [undefined, { numeric: true }], [['de'], { ignorePunctuation: true }], ['en', { caseFirst: 'upper' }], ['sv', undefined]].map(([l, p]) => L.map(a => L.map(b => a.localeCompare(b, l, p)).join()));
  if (/(\d+)-(\w+)/.test('ab 12-xy cd')) o.re = [RegExp.$1, RegExp.$2, RegExp.$3, RegExp.lastMatch, RegExp['$&'], RegExp.leftContext, RegExp.rightContext, RegExp.input, RegExp.lastParen];
  'x=1;y=2'.replace(/(\w)=(\d)/g, ''); o.re2 = [RegExp.$1, RegExp.$2]; 'q7'.match(/q(\d)/); o.re3 = RegExp.$1; /nada/.test('x'); o.re4 = RegExp.$1;
  o.timer = [typeof setTimeout(() => {}, 5).unref, typeof clearTimeout, (() => { try { setTimeout('x', 1); } catch (e) { return [e.name, e.code]; } })()];
  o.enc = [...new TextEncoder().encode('ação €😀')]; const d = (b, l, p) => { try { return new TextDecoder(l, p).decode(new Uint8Array(b)); } catch (e) { return [e.name, e.code]; } };
  o.dec = [d([0xef, 0xbb, 0xbf, 97, 0xc3, 0xa7]), d([0xff, 97, 0xc3]), d([97, 0xc3], 'utf-8', { fatal: true }), d([97, 0, 231, 0], 'utf-16le'), d([0x80, 0xe7, 0x9f], 'latin1'), d([1], 'nao-existe'), d([0xef, 0xbb, 0xbf, 97], 'utf8', { ignoreBOM: true })];
  o.tipos = ['performance', 'queueMicrotask', 'atob', 'btoa', 'DOMException', 'InternalError', 'navigator', 'process', 'require', 'globalThis', 'structuredClone', 'fetch', 'Buffer'].map(k => typeof globalThis[k]);
  return JSON.stringify(o);
})()
