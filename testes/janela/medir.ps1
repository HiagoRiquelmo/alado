param([int]$Pid1,[int]$Pid2,[int]$Sec=20)
function Arv($root){ $all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine,Name; $ids=@($root); do{ $n=$ids.Count; $ids=@($all | ? { $_.ProcessId -in $ids -or $_.ParentProcessId -in $ids } | % ProcessId) } while($ids.Count -ne $n); $all | ? { $_.ProcessId -in $ids } }
$t=@{}; foreach($r in $Pid1,$Pid2){ $t[$r]=Arv $r }
$c0=@{}; foreach($r in $Pid1,$Pid2){ foreach($p in $t[$r]){ $c0[$p.ProcessId]=(Get-Process -Id $p.ProcessId).TotalProcessorTime.TotalSeconds } }
$sw=[Diagnostics.Stopwatch]::StartNew(); Start-Sleep $Sec; $dt=$sw.Elapsed.TotalSeconds
foreach($r in $Pid1,$Pid2){ $sp=0;$sc=0;$sw2=0; "--- raiz $r"; foreach($p in $t[$r]){ $q=Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if(!$q){continue}; $cpu=($q.TotalProcessorTime.TotalSeconds-$c0[$p.ProcessId])/$dt*100; $k=if($p.CommandLine -match '--type=(\S+)'){$Matches[1]}else{'principal'}; if($p.CommandLine -match 'utility-sub-type=(\S+)'){$k+=' '+$Matches[1]}; $sp+=$q.PrivateMemorySize64;$sc+=$cpu;$sw2+=$q.WorkingSet64
"{0,-52} cpu {1,5:N2}%  priv {2,6:N1} MB  ws {3,6:N1} MB" -f "$($p.Name) $k",$cpu,($q.PrivateMemorySize64/1MB),($q.WorkingSet64/1MB) }; "TOTAL cpu {0:N2}%  priv {1:N0} MB  ws {2:N0} MB" -f $sc,($sp/1MB),($sw2/1MB) }
