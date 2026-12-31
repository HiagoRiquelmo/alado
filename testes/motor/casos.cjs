// Lado do original nos casos de plugin: gera os casos, roda no pluginHost.js e grava a E/S de cada um.
// uso: electron(como Node) casos.cjs <cópia do original> <saída>
const fs = require('fs'), vm = require('vm'), path = require('path');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p));
const { PluginInstance, probePlugin } = require(path.join(src, 'src/engine/pluginHost'));
const { transformModule } = require(path.join(src, 'src/engine/transform'));
(0, eval)(fs.readFileSync(path.join(__dirname, 'cenario.js'), 'utf8') + ';globalThis.C={cases,runCase}');
const plug = path.join(src, 'plugins').replace(/\\/g, '/'), q = __dirname.replace(/\\/g, '/');
const cs = C.cases(plug, q, [...probePlugin(plug + '/MSI_Mystic_Light.js', {}).productIds]);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(out + '/casos.json', JSON.stringify(cs));
const real = Date.now, setClock = (inst, f) => { Date.now = f; vm.runInContext('Date', inst.context).now = f; };
fs.writeFileSync(out + '/casos-node.json', JSON.stringify(cs.map(c => C.runCase(PluginInstance, setClock, c)))); Date.now = real;
// linguagem: comparação de textos, RegExp.$1, setTimeout e TextDecoder, como um plugin de terceiros poderia usar
const lang = fs.readFileSync(path.join(__dirname, 'linguagem.js'), 'utf8');
const c = vm.createContext({ setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder });
fs.writeFileSync(out + '/lingua-node.json', vm.runInContext(lang, c));
