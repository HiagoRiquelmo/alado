# Toca bem baixinho (-50 dB) um sinal de teste: ruído, 48 kHz. Fica só na memória.
param([int]$Seg=8)
$r=48000;$n=$r*$Seg;$ms=New-Object IO.MemoryStream;$w=New-Object IO.BinaryWriter $ms;$x=New-Object Random 7
$w.Write([char[]]'RIFF');$w.Write([int](36+$n*4));$w.Write([char[]]'WAVEfmt ');$w.Write([int]16);$w.Write([int16]1);$w.Write([int16]2);$w.Write([int]$r);$w.Write([int]($r*4));$w.Write([int16]4);$w.Write([int16]16);$w.Write([char[]]'data');$w.Write([int]($n*4))
$b=New-Object byte[] ($n*4);$x.NextBytes($b);Add-Type 'public class Z{public static void B(byte[] b){for(int i=0;i<b.Length;i+=2){b[i]=(byte)(b[i]%100);b[i+1]=0;}}}';[Z]::B($b);$w.Write($b);$ms.Position=0
(New-Object Media.SoundPlayer $ms).PlaySync()
