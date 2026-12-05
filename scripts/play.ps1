param(
  [Parameter(Mandatory = $true)][string]$Wav
)

$ErrorActionPreference = 'Stop'
$player = New-Object System.Media.SoundPlayer $Wav
$player.PlaySync()
