# Copia um video na resolucao do monitor com o codificador do proprio Windows (Media Foundation, aceleracao da
# placa de video quando houver). Chamado por videoFit.js; imprime 'ok' no fim. Sem audio: o papel de parede e mudo.
param([string]$In, [string]$Out, [int]$W, [int]$H, [int]$Fps = 30, [int]$Bitrate = 10000000)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$asTaskP = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1' })[0]
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait() | Out-Null; $task.Result }
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Media.Transcoding.MediaTranscoder, Windows.Media.Transcoding, ContentType = WindowsRuntime]
[void][Windows.Media.MediaProperties.MediaEncodingProfile, Windows.Media.MediaProperties, ContentType = WindowsRuntime]
$src = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($In)) ([Windows.Storage.StorageFile])
$folder = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync((Split-Path $Out))) ([Windows.Storage.StorageFolder])
$dst = Await ($folder.CreateFileAsync((Split-Path $Out -Leaf), [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
$prof = [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateMp4([Windows.Media.MediaProperties.VideoEncodingQuality]::HD1080p)
$prof.Video.Width = $W; $prof.Video.Height = $H; $prof.Video.Bitrate = $Bitrate
$prof.Video.FrameRate.Numerator = $Fps; $prof.Video.FrameRate.Denominator = 1
$prof.Audio = $null
$tr = New-Object Windows.Media.Transcoding.MediaTranscoder
$tr.HardwareAccelerationEnabled = $true
$tr.VideoProcessingAlgorithm = [Windows.Media.Transcoding.MediaVideoProcessingAlgorithm]::MrfCrf444
$prep = Await ($tr.PrepareFileTranscodeAsync($src, $dst, $prof)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
if (-not $prep.CanTranscode) { throw "nao pode transcodificar: $($prep.FailureReason)" }
$task = $asTaskP.MakeGenericMethod([double]).Invoke($null, @($prep.TranscodeAsync()))
$task.Wait() | Out-Null
'ok'
