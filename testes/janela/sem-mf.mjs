// Windows sem o Media Foundation (edições "N"): cópia do programa que procura as DLLs por um nome que não existe.
// O app tem de abrir e o papel de parede em vídeo tem de tocar pela WebView2. node sem-mf.mjs <alado.exe>
import fs from 'fs'; import path from 'path'; import { spawn, execFileSync } from 'child_process'; import { profile, PORTAS } from './par.mjs'; import { connect, sleep } from './cdp.mjs';
const P = profile('sem-mf'), exe = path.join(P, 'alado-sem-mf.exe'), b = fs.readFileSync(process.argv[2]); let n = 0; const normal = process.argv[3] === 'normal';
if (!normal) for (const d of ['mfplat.dll', 'mfreadwrite.dll']) for (const enc of ['latin1', 'utf16le']) { const a = Buffer.from(d, enc), z = Buffer.from(d.replace('mf', 'zq'), enc); for (let i = 0; (i = b.indexOf(a, i)) >= 0; n++) z.copy(b, i); }
fs.writeFileSync(exe, b); console.log('nomes trocados:', n);
const ps = c => execFileSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' }).trim();
// sem a caixa de erro do Windows na tela, se o programa nem começar (o modo de erro passa para o filho)
const cmd = `Add-Type -Name U -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetErrorMode(uint m);'; [void][W.U]::SetErrorMode(3); $i = New-Object Diagnostics.ProcessStartInfo '${exe}', '--profile="${P}" --no-hardware --hidden'; $i.UseShellExecute = $false; $p = [Diagnostics.Process]::Start($i); $r = @($p.Id); if ($p.WaitForExit(4000)) { $r += 'saiu 0x{0:X8}' -f $p.ExitCode }; $r | Out-File -Encoding ascii '${P}\\saida.txt'`;
// sem canos: o app herdaria a saída e o comando só terminaria com ele
execFileSync('powershell', ['-NoProfile', '-Command', cmd], { stdio: 'ignore', timeout: 30000, env: { ...process.env, ALADO_UI: path.resolve(import.meta.dirname, '../../ui'), ALADO_DEPURAR: String(PORTAS[1]) } });
const out = fs.readFileSync(path.join(P, 'saida.txt'), 'latin1').trim().split(/\r?\n/);
const pid = Number(out[0]);
if (out[1]) { console.log('NÃO ABRIU:', out[1]); process.exit(1); }
try {
  const c = await connect(PORTAS[1], 40); await sleep(2000);
  const conta = () => ps(`$a = Get-CimInstance Win32_Process; $w = @($a | ? { $_.Name -eq 'alado-sem-mf.exe' -and $_.CommandLine -match 'alado-wallpaper' }); $n = 0; foreach ($x in $w) { $n += @($a | ? { $_.ParentProcessId -eq $x.ProcessId -and $_.Name -eq 'msedgewebview2.exe' }).Count }; "$($w.Count) processo(s) de papel de parede, $n com WebView2"`);
  console.log(await c.ev(`(async()=>{window.st=[];api.wallpaper.onStatus(s=>st.push(s));const l=(await api.library.starter('wallpaper')).items;const v=l.find(x=>/mp4$/.test(x.key));const i=await api.library.installStarter(v.key,'wallpaper');window.vid=i.items[0].id;await api.wallpaper.set({item:vid,enabled:true});await new Promise(r=>setTimeout(r,5000));return JSON.stringify({abriu:document.body.innerText.length>0,arquivo:v.key,avisos:st})})()`), conta());
  // recomeça: o anterior só sai antes dos 10 s se o novo avisar que o vídeo já está na tela
  await c.ev("api.wallpaper.set({fit:'contain'})"); await sleep(5500); console.log('trocou:', conta(), await c.ev('JSON.stringify(st)'));
  await c.ev(`api.wallpaper.set({enabled:false})`); await sleep(1500); c.close();
} finally { ps(`Get-CimInstance Win32_Process | ? { $_.Name -eq 'alado-sem-mf.exe' } | % { Stop-Process -Id $_.ProcessId -Force }`); } process.exit(0);
