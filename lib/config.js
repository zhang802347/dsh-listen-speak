/**
 * 配置解析：所有字段都可省略，省略时按本机情况自动找。
 *
 * 目标机器（Windows + 本仓作者那台）装得比较散：
 *   - FFmpeg 在 D:\tools\ffmpeg\...\bin
 *   - faster-whisper 在系统 Python 3.11，模型缓存在 E:\asr\models
 *   - Breeze TTS 在 D:\breeze-tts（自带 .venv）
 * 所以默认值先探测这些位置，再退回 PATH；换机器就写 config 覆盖。
 */
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_WORDS, parseWords } from './wake.js';

const FALLBACK_FFMPEG = [
  'D:\\tools\\ffmpeg\\ffmpeg-master-latest-win64-gpl\\bin\\ffmpeg.exe',
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
];

const FALLBACK_PY312 = [
  join(homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python311', 'python.exe'),
  'C:\\Python311\\python.exe',
];

/** 第一个存在的路径，没有就返回 null。 */
function firstExisting(paths) {
  for (const path of paths) {
    if (path && existsSync(path)) return path;
  }
  return null;
}

/** 有则该字段，无则 undefined（不把 null 塞进配置）。 */
function pick(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * 合并用户配置与自动探测结果。
 * @param {Record<string, unknown> | undefined} config 组合包里的 config。
 */
export function resolveConfig(config = {}) {
  const user = config && typeof config === 'object' ? config : {};

  const ffmpegPath =
    pick(user.ffmpegPath) || firstExisting(FALLBACK_FFMPEG) || 'ffmpeg';

  const asrPython =
    pick(user.asrPython) ||
    firstExisting(FALLBACK_PY312) ||
    'python';

  const ttsDir = pick(user.ttsDir) || 'D:\\breeze-tts';
  const ttsPython =
    pick(user.ttsPython) ||
    firstExisting([join(ttsDir, '.venv', 'Scripts', 'python.exe')]) ||
    asrPython;
  const ttsModel =
    pick(user.ttsModel) || join(ttsDir, 'models', 'breeze-tts-2');

  const asrDevice = pick(user.asrDevice) || 'cpu';
  const computeType =
    pick(user.asrComputeType) ||
    (asrDevice === 'cuda' ? 'float16' : 'int8');

  // 留空 = 让执行体自己试：商店版的 pwsh 是执行别名，Node 的 existsSync 看不见它，
  // 只能真起一次才知道能不能用。
  const powershellPath = pick(user.powershellPath) || '';

  return {
    // 进程
    ffmpegPath,
    asrPython,
    ttsPython,
    powershellPath,

    // 听
    asrModel: pick(user.asrModel) || 'large-v3-turbo',
    asrDevice,
    asrComputeType: computeType,
    asrThreads: num(user.asrThreads, 0),
    modelDownloadRoot: pick(user.modelDownloadRoot) || 'E:\\asr\\models',
    language: pick(user.language) || 'zh',
    initialPrompt: pick(user.initialPrompt) || '以下是普通话的句子。',
    // 录音那层已经靠能量检测把静音掐掉了，Whisper 再切一遍只会把长句切碎、还慢。
    vadFilter: user.vadFilter === true,
    beamSize: num(user.beamSize, 5),
    micDevice: pick(user.micDevice) || '',
    /** 麦克风名字里带这些词的当作虚拟设备，自动选择时跳过。 */
    virtualMicKeywords: Array.isArray(user.virtualMicKeywords)
      ? user.virtualMicKeywords.map(String)
      : ['VB-Audio', 'CABLE', 'Virtual', '虚拟', 'Stereo Mix', '立体声混音'],
    recordSeconds: num(user.recordSeconds, 6),
    maxRecordSeconds: num(user.maxRecordSeconds, 60),

    // 说
    ttsEngine: pick(user.ttsEngine) || 'breeze', // breeze | system | sovits
    ttsVoiceId: pick(user.ttsVoiceId) || 'gentle',
    voiceSessionId: pick(user.voiceSessionId) || '',
    wakeEnabled: user.wakeEnabled === true && parseWords(user.wakeWords ?? DEFAULT_WORDS).length > 0,
    wakeWords: parseWords(user.wakeWords ?? DEFAULT_WORDS).join('、'),
    // CosyVoice3（Feiyu 音色包）：本机快嘴
    cosyDir: pick(user.cosyDir) || 'D:\\CosyVoice-src\\CosyVoice-main',
    cosyPython:
      pick(user.cosyPython) ||
      join(pick(user.cosyDir) || 'D:\\CosyVoice-src\\CosyVoice-main', '.venv', 'Scripts', 'python.exe'),
    cosyPort: num(user.cosyPort, 9880),
    cosyStyle: pick(user.cosyStyle) || 'cute',
    cosySpeed: num(user.cosySpeed, 1),
    cosyStartTimeoutMs: num(user.cosyStartTimeoutMs, 300_000),

    // 云端（任何 OpenAI 兼容的 /audio/speech 与 /audio/transcriptions）
    cloudBaseUrl: pick(user.cloudBaseUrl) || 'https://api.openai.com/v1',
    cloudKey: pick(user.cloudKey) || '',
    cloudModel: pick(user.cloudModel) || 'gpt-4o-mini-tts',
    cloudVoice: pick(user.cloudVoice) || 'alloy',
    cloudVoices: Array.isArray(user.cloudVoices)
      ? user.cloudVoices.map(String)
      : ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'],
    asrProvider: pick(user.asrProvider) || 'local',
    cloudAsrBaseUrl: pick(user.cloudAsrBaseUrl) || pick(user.cloudBaseUrl) || 'https://api.openai.com/v1',
    cloudAsrKey: pick(user.cloudAsrKey) || pick(user.cloudKey) || '',
    cloudAsrModel: pick(user.cloudAsrModel) || 'whisper-1',

    // 认人（声纹）
    recognizeVoices: ![false, 'false'].includes(user.recognizeVoices),
    speakerModel:
      pick(user.speakerModel) ||
      join(homedir(), '.dsh-listen-speak', 'models', 'speaker-campplus.onnx'),
    speakerAccept: num(user.speakerAccept, 0.35),
    speakerMargin: num(user.speakerMargin, 0.08),
    enrollSeconds: num(user.enrollSeconds, 8),

    // 听语气（emotion2vec ONNX，约 370MB）
    recognizeEmotion: ![false, 'false'].includes(user.recognizeEmotion),
    toneAdapt: ![false, 'false'].includes(user.toneAdapt),
    emotionModelDir:
      pick(user.emotionModelDir) || join(homedir(), '.dsh-listen-speak', 'models'),
    emotionModel:
      pick(user.emotionModel) ||
      join(pick(user.emotionModelDir) || join(homedir(), '.dsh-listen-speak', 'models'), 'emotion-model.onnx'),
    emotionClassifier:
      pick(user.emotionClassifier) ||
      join(pick(user.emotionModelDir) || join(homedir(), '.dsh-listen-speak', 'models'), 'emotion-classifier.bin'),
    emotionLabels:
      pick(user.emotionLabels) ||
      join(pick(user.emotionModelDir) || join(homedir(), '.dsh-listen-speak', 'models'), 'emotion-labels.txt'),
    ttsDir,
    ttsModel,
    ttsPort: num(user.ttsPort, 7860),
    ttsStyle:
      pick(user.ttsStyle) ||
      '一位声音清亮、语气温柔的年轻女性，语速偏慢，声音有点低。',
    ttsCfgScale: num(user.ttsCfgScale, 3),
    sapiVoice: pick(user.sapiVoice) || 'Microsoft Huihui Desktop',

    // 超时
    asrTimeoutMs: num(user.asrTimeoutMs, 180_000),
    ttsTimeoutMs: num(user.ttsTimeoutMs, 240_000),
    ttsStartTimeoutMs: num(user.ttsStartTimeoutMs, 300_000),
    playTimeoutMs: num(user.playTimeoutMs, 300_000),

    // 运行时杂项
    workDir: pick(user.workDir) || join(tmpdir(), 'dsh-listen-speak'),
    hfEndpoint: pick(user.hfEndpoint) || 'https://hf-mirror.com',
    cudaDllDirs: Array.isArray(user.cudaDllDirs)
      ? user.cudaDllDirs.map(String)
      : [
          join(ttsDir, '.venv', 'Lib', 'site-packages', 'torch', 'lib'),
          join(dirname(dirname(dirname(asrPython))), 'Lib', 'site-packages', 'nvidia', 'cublas', 'bin'),
        ],
  };
}
