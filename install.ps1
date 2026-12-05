# 听与说 · 环境自检
#
# 用法（在插件目录里）：
#   powershell -ExecutionPolicy Bypass -File install.ps1
#
# 它只检查、不下载：模型加起来十几 G，得让你自己看着装。
$ErrorActionPreference = 'Continue'

function Test-Cmd($name, $args = @('-version')) {
  try {
    $out = & $name @args 2>&1
    return @{ ok = $LASTEXITCODE -eq 0; detail = ($out | Select-Object -First 1) }
  } catch {
    return @{ ok = $false; detail = '没找到' }
  }
}

Write-Host ''
Write-Host '听与说 · 环境自检' -ForegroundColor Cyan
Write-Host '------------------'

# FFmpeg
$ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($ff) {
  Write-Host "[OK] FFmpeg：$($ff.Source)"
} else {
  Write-Host '[缺] FFmpeg：录音要它。装好以后把 bin 目录加进 PATH，或者在插件配置里写 ffmpegPath。' -ForegroundColor Yellow
}

# Python + faster-whisper
$py = Get-Command python -ErrorAction SilentlyContinue
if ($py) {
  $probe = & $py.Source -c "import faster_whisper; print(faster_whisper.__version__)" 2>&1
  if ($LASTEXITCODE -eq 0) {
    Write-Host "[OK] faster-whisper：$probe（$($py.Source)）"
  } else {
    Write-Host '[缺] faster-whisper：python -m pip install faster-whisper' -ForegroundColor Yellow
  }
} else {
  Write-Host '[缺] Python 3.10+：本机听写要用它跑 faster-whisper。' -ForegroundColor Yellow
}

# Whisper 模型
$modelRoot = 'E:\asr\models'
if (Test-Path $modelRoot) {
  $count = (Get-ChildItem $modelRoot -Directory -Filter 'models--*' -ErrorAction SilentlyContinue).Count
  Write-Host "[OK] Whisper 模型缓存：$modelRoot（$count 个）"
} else {
  Write-Host "[提示] Whisper 模型默认放 $modelRoot；第一次听写会自动从 hf-mirror 下（约 1.5G）。" -ForegroundColor Yellow
}

# CosyVoice（可选，本机快嘴）
$cosyDir = 'D:\CosyVoice-src\CosyVoice-main'
if (Test-Path (Join-Path $cosyDir 'feiyu_server.py')) {
  Write-Host "[OK] CosyVoice：$cosyDir"
} else {
  Write-Host '[可选] CosyVoice 没装：想要本机快嘴才需要（见 README 的「本机 CosyVoice」一节）；云端 Key 或系统音色可以不装。' -ForegroundColor DarkGray
}

# DSH profile
if ($env:DSH_PROFILE_DIR) {
  Write-Host "[OK] DSH profile：$env:DSH_PROFILE_DIR"
} else {
  Write-Host '[提示] 没检测到 DSH profile 环境变量：可能是在普通命令行里跑的，装插件请回到 DSH 里操作。' -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '装法：DSH → 设置 → 插件 → 添加插件 → 选这个目录（本地目录安装）。' -ForegroundColor Cyan
Write-Host '装完在新会话里跑 ear_health，缺什么它会说。'
Write-Host ''
