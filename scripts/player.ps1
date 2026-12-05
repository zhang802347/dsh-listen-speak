param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$player = New-Object System.Media.SoundPlayer
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line -eq '') { continue }
  if ($line -eq 'quit') { break }
  try {
    $player.SoundLocation = $line
    $player.Load()
    $player.PlaySync()
    [Console]::Out.WriteLine('done')
  }
  catch {
    [Console]::Out.WriteLine('error ' + $_.Exception.Message)
  }
  [Console]::Out.Flush()
}
