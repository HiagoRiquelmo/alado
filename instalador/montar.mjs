// Monta o instalador e a versão portátil: node instalador/montar.mjs [--so-pasta]
// Precisa do Rust, das ferramentas de C++ da Microsoft e do electron-builder (npm install dentro de "instalador", ou
// ELECTRON_BUILDER com o caminho do cli.js dele). O electron-builder só empacota: nada do Electron vai para o app.
import fs from 'fs'; import os from 'os'; import path from 'path'; import { execFileSync } from 'child_process';
const DIR = import.meta.dirname, ROOT = path.dirname(DIR), OUT = path.join(DIR, 'saida'), APP = path.join(OUT, 'win-unpacked');
// as pastas deste PC (e o nome de usuário) não vão para dentro do programa
const cargo = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
const flags = ['-Ctarget-feature=+crt-static', ...[[ROOT, 'alado'], [cargo, 'cargo'], [os.homedir(), '~']].map(([a, b]) => `--remap-path-prefix=${a}=${b}`)];
execFileSync('cargo', ['build', '--release', '--bin', 'alado'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') } });
const target = process.env.CARGO_TARGET_DIR || path.join(ROOT, 'target');
fs.rmSync(APP, { recursive: true, force: true }); fs.mkdirSync(APP, { recursive: true });
fs.copyFileSync(path.join(target, 'release/alado.exe'), path.join(APP, 'Alado Rust.exe'));
// a pasta "ui" vai sem o que só serve para montar o instalador
const skip = new Set(['installer.nsh', 'licenca.txt', 'icon-source.png', 'icon.png', 'icons'].map(f => path.join(ROOT, 'ui/build', f)));
fs.cpSync(path.join(ROOT, 'ui'), path.join(APP, 'ui'), { recursive: true, preserveTimestamps: true, filter: f => !skip.has(f) && !/backup/i.test(path.relative(ROOT, f)) });
if (fs.readFileSync(path.join(APP, 'Alado Rust.exe')).includes(os.homedir())) throw new Error('o programa carrega o caminho desta conta do Windows');
// licenças do que foi compilado junto
const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-msvc'], { cwd: ROOT, maxBuffer: 1 << 28 }));
const parts = [];
for (const p of meta.packages.filter(p => p.source).sort((a, b) => a.name.localeCompare(b.name))) {
  const d = path.dirname(p.manifest_path), l = fs.readdirSync(d).filter(f => /^(licen[cs]e|copying|unlicense)/i.test(f) && fs.statSync(path.join(d, f)).isFile());
  parts.push(`===== ${p.name} ${p.version} (${p.license || 'ver texto'})\n\n${l.map(f => fs.readFileSync(path.join(d, f), 'utf8').trim()).join('\n\n')}`);
}
const vendor = path.join(ROOT, 'vendor/hidapi'); parts.push('===== hidapi 0.15.0\n\n' + fs.readdirSync(vendor).filter(f => /^licen/i.test(f)).map(f => fs.readFileSync(path.join(vendor, f), 'utf8').trim()).join('\n\n'));
fs.writeFileSync(path.join(APP, 'LICENCAS-DE-TERCEIROS.txt'), parts.join('\n\n\n'));
fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(APP, 'LICENSE.txt'));
if (process.argv.includes('--so-pasta')) process.exit(0);
const cli = process.env.ELECTRON_BUILDER || path.join(DIR, 'node_modules/electron-builder/cli.js');
const pack = t => execFileSync(process.execPath, [cli, '--win', t, '--x64', '--prepackaged', APP, '--projectDir', DIR, '--publish', 'never'], { cwd: DIR, stdio: 'inherit' });
pack('nsis');
// na versão portátil o electron-builder sempre põe um auxiliar em "resources", que o app não usa
fs.mkdirSync(path.join(APP, 'resources')); pack('portable'); fs.rmSync(path.join(APP, 'resources'), { recursive: true });
console.log(fs.readdirSync(OUT).filter(f => f.endsWith('.exe')).map(f => `${f} ${(fs.statSync(path.join(OUT, f)).size / 1048576).toFixed(0)} MB`).join('\n'));
// os vídeos e imagens quase não comprimem: um pacote menor que eles ficou incompleto
const media = fs.readdirSync(path.join(APP, 'ui/build/biblioteca-inicial'), { recursive: true, withFileTypes: true }).filter(f => f.isFile()).reduce((n, f) => n + fs.statSync(path.join(f.parentPath, f.name)).size, 0);
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.exe') && fs.statSync(path.join(OUT, f)).size < media * 0.9) throw new Error(`${f} está incompleto`);
