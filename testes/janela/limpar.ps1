# Encerra só o que os testes abriram: processos cujo comando aponta para um perfil dentro de <pasta>\par.
$m=($env:PASTA -replace '/','\')+'\par\'
Get-CimInstance Win32_Process | ? { $_.Name -in 'alado.exe','electron.exe','msedgewebview2.exe' -and $_.CommandLine -and $_.CommandLine.Contains($m) } | % { Stop-Process -Id $_.ProcessId -Force -EA SilentlyContinue }
