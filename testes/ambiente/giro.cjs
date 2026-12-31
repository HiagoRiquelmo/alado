// Gera testes/giro.json com o trecho do original que põe a imagem de pé (monitor girado).
const fs = require('fs'), path = require('path'), src = fs.readFileSync(process.argv[2] + '/src/capture/dxgiCapture.js', 'utf8').replace(/\r/g, '');
const a = src.indexOf('    const rgba = this.rgba, bgra = this.bgra'), b = src.indexOf('  close() {', a), f = new Function(src.slice(a, src.lastIndexOf('}', b)));
const out = []; for (const turn of [0, 90, 180, 270]) for (const [w, h] of [[5, 3], [3, 5], [1, 4], [120, 67]]) { const bgra = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 73 + (i >> 5)) & 255); const r = f.call({ turn, sw: w, sh: h, bgra, rgba: new Uint8Array(bgra.length) }); out.push({ turn, w, h, bgra: [...bgra], rw: r.w, rh: r.h, rgba: [...r.data] }); }
fs.writeFileSync(path.join(__dirname, '../giro.json'), JSON.stringify(out)); console.log(out.length, 'casos');
