$ErrorActionPreference = 'Stop'
# Copied verbatim from the packaged app bundle into a single private job directory.
# The only input is a bounded JSON text file. No user-controlled path, SSML,
# command, output device or arbitrary voice name is accepted.
$taskDirectory = [IO.Path]::GetFullPath($PSScriptRoot)
if ([IO.Path]::GetFileName($taskDirectory) -notmatch '^job-[A-Za-z0-9]+$') { throw 'Invalid voice job directory' }
if ((Get-Item -LiteralPath $taskDirectory).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected voice job directory' }
$inputFile = Join-Path $taskDirectory 'request.json'
if ((Get-Item -LiteralPath $inputFile).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Redirected voice input' }
if ((Get-Item -LiteralPath $inputFile).Length -gt 8192) { throw 'Voice input is too large' }
$request = [IO.File]::ReadAllText($inputFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
if ($request.schema -ne 1 -or $request.text -isnot [string] -or [string]::IsNullOrWhiteSpace($request.text) -or $request.text.Length -gt 600) { throw 'Invalid voice text' }
$outputFile = Join-Path $taskDirectory 'output.wav'
$metadataFile = Join-Path $taskDirectory 'voice.json'
if ((Test-Path -LiteralPath $outputFile) -or (Test-Path -LiteralPath $metadataFile)) { throw 'Voice output already exists' }
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices = @($speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -match '^zh(?:-|$)' })
  if ($voices.Count -eq 0) { throw 'No installed Chinese voice' }
  $selected = $voices | Where-Object { $_.VoiceInfo.Name -eq 'Microsoft Huihui Desktop' } | Select-Object -First 1
  if (-not $selected) { $selected = $voices[0] }
  $speaker.SelectVoice($selected.VoiceInfo.Name)
  $speaker.Rate = 0
  $speaker.Volume = 100
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $speaker.SetOutputToWaveFile($outputFile, $format)
  $speaker.Speak([string]$request.text)
  $speaker.SetOutputToNull()
  $metadata = @{ voice = $selected.VoiceInfo.Name; culture = $selected.VoiceInfo.Culture.Name } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($metadataFile, $metadata, (New-Object Text.UTF8Encoding($false)))
} finally { $speaker.Dispose() }
