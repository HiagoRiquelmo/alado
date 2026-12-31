# Janelinha de teste (não toma o foco) que troca de cor o tempo todo e para nos últimos segundos.
param([int]$Mover=6,[int]$Parar=3)
Add-Type -A System.Windows.Forms,System.Drawing
Add-Type -R System.Windows.Forms 'public class Q:System.Windows.Forms.Form{protected override bool ShowWithoutActivation{get{return true;}}protected override System.Windows.Forms.CreateParams CreateParams{get{var c=base.CreateParams;c.ExStyle|=0x08000088;return c;}}}'
$f=New-Object Q; $f.FormBorderStyle='None'; $f.StartPosition='Manual'; $f.Left=60; $f.Top=60; $f.Width=520; $f.Height=300; $n=0; $w=[Diagnostics.Stopwatch]::StartNew()
$t=New-Object Windows.Forms.Timer; $t.Interval=10
$t.add_Tick({ $s=$w.Elapsed.TotalSeconds; if($s -gt $Mover+$Parar){$f.Close()} elseif($s -lt $Mover){ $script:n++; $f.BackColor=[Drawing.Color]::FromArgb(($n*37)%256,($n*91)%256,($n*53)%256) } }); $t.Start(); [Windows.Forms.Application]::Run($f)
