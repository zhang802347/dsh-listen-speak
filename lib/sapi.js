/**
 * 备用嗓子：Windows 自带的 SAPI（System.Speech）。
 *
 * 声音是机器音，但零延迟、不占显卡，Breeze 没起得来或者只想快听一句时用。
 * 文本写进 UTF-8 临时文件再由 PowerShell 读，避免中文和引号在命令行里被吃掉。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecked } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'scripts', 'speak.ps1');

/**
 * @param {{powershell: string, text: string, out: string, voice?: string}} options
 */
export async function synthesizeSystem({ powershell, text, out, voice }) {
  mkdirSync(dirname(out), { recursive: true });
  const textFile = out.replace(/\.wav$/i, '.txt');
  writeFileSync(textFile, text, 'utf8');

  await runChecked(
    powershell,
    [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT,
      '-TextFile', textFile,
      '-Out', out,
      '-Voice', voice || '',
    ],
    { timeoutMs: 120_000 },
    'Windows 语音合成',
  );
  return { wav: out };
}

/** 列出本机可用的 SAPI 中文音色。 */
export async function listSystemVoices(powershell) {
  const result = await runChecked(
    powershell,
    [
      '-NoProfile',
      '-Command',
      "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }",
    ],
    { timeoutMs: 30_000 },
    '列出系统音色',
  );
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
