param(
  [Parameter(Mandatory = $true)][string]$TextFile,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Voice = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($Voice -ne '') {
    try { $synth.SelectVoice($Voice) } catch { }
  }
  $text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
  if ($text.Trim() -eq '') { throw 'nothing to say' }
  $synth.SetOutputToWaveFile($Out)
  $synth.Speak($text)
}
finally {
  $synth.Dispose()
}
