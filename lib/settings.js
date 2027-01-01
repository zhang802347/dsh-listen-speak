/**
 * 设置文件的读写。
 *
 * 面板上调的东西不能只活在内存里——DSH 一重启就没了。也不用去改 profile 的
 * cordis.patch.yml（那是安装配置，属于宿主），单独存一份 JSON：
 * 默认 ~/.dsh-listen-speak/settings.json。
 *
 * 优先级：设置文件 > 补丁配置 > 自动探测的默认值。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseWords } from './wake.js';

export const UI_EDITABLE_KEYS = [
  'micDevice',
  'ttsEngine',
  'ttsVoiceId',
  'ttsStyle',
  'voiceSessionId',
  'wakeEnabled',
  'wakeWords',
  'asrDevice',
  'asrModel',
  'asrProvider',
  'recognizeVoices',
  'recognizeEmotion',
  'toneAdapt',
  'speakerAccept',
  'speakerMargin',
  'cloudBaseUrl',
  'cloudKey',
  'cloudModel',
  'cloudVoice',
  'cloudAsrBaseUrl',
  'cloudAsrKey',
  'cloudAsrModel',
  'recordSeconds',
  'language',
];

export function defaultSettingsFile() {
  return join(homedir(), '.dsh-listen-speak', 'settings.json');
}

/** 读设置文件；不存在或坏了就当空。 */
export function readSettings(file) {
  if (!file || !existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 只留面板管得着的字段，顺手去掉空值。 */
export function pickEditable(input) {
  const output = {};
  for (const key of UI_EDITABLE_KEYS) {
    const value = input?.[key];
    if (value === undefined || value === null) continue;
    if (key === 'wakeEnabled' && typeof value !== 'boolean') throw new Error('唤醒开关必须是布尔值。');
    if (key === 'wakeWords') {
      const words = parseWords(value);
      if (!words.length) throw new Error('请至少填一个 2–16 字的名字，不能用挂断口令。');
      output[key] = words.join('、');
      continue;
    }
    if (typeof value === 'string' && value.trim() === '') {
      output[key] = '';
      continue;
    }
    output[key] = ['number', 'boolean'].includes(typeof value) ? value : String(value).trim();
  }
  return output;
}

/** 合并写回：只覆盖面板管的字段，别把别人写进去的东西冲掉。 */
export function writeSettings(file, patch) {
  const current = readSettings(file);
  const next = { ...current, ...pickEditable(patch) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}
