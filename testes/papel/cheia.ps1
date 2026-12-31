# Janela sem moldura do tamanho da tela por $Seg segundos (faz o papel de um jogo em tela cheia).
param([int]$Seg = 6)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$f = New-Object Windows.Forms.Form -Property @{ FormBorderStyle = 'None'; StartPosition = 'Manual'; Location = '0,0'; Size = [Windows.Forms.Screen]::PrimaryScreen.Bounds.Size; BackColor = 'Black'; TopMost = $true; ShowInTaskbar = $false }
$t = New-Object Windows.Forms.Timer -Property @{ Interval = $Seg * 1000 }; $t.add_Tick({ $f.Close() }); $f.add_Shown({ $f.Activate(); $t.Start() }); [void]$f.ShowDialog()
