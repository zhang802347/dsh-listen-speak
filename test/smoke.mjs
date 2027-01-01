/**
 * 冒烟测试：不经过 DSH，直接跑插件里的模块。
 *   node test/smoke.mjs [--with-tts] [--record]
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveConfig } from '../lib/config.js';
import { listAudioInputDevices, pickDefaultMicrophone, recordMicrophone } from '../lib/recorder.js';
import { AsrWorker } from '../lib/asr.js';
import { BreezeTts } from '../lib/tts.js';
import { pcmToWav } from '../lib/wav.js';
import { synthesizeSystem, listSystemVoices } from '../lib/sapi.js';
import { apply, inject } from '../index.js';
import { matchWake } from '../lib/wake.js';

const args = new Set(process.argv.slice(2));
const workDir = mkdtempSync(join(tmpdir(), 'listen-smoke-'));
process.on('exit', () => rmSync(workDir, { recursive: true, force: true }));
const cfg = resolveConfig({ workDir });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

console.log('config:', {
  ffmpegPath: cfg.ffmpegPath,
  asrPython: cfg.asrPython,
  asrModel: cfg.asrModel,
  asrDevice: cfg.asrDevice,
  ttsPython: cfg.ttsPython,
  ttsModel: cfg.ttsModel,
});

check('ffmpeg 存在', existsSync(cfg.ffmpegPath), cfg.ffmpegPath);
check('asr python 存在', existsSync(cfg.asrPython), cfg.asrPython);

// 1. 插件能注册
{
  const registered = [];
  const fakeCtx = {
    tools: { register: (definition) => (registered.push(definition), () => {}) },
    effect: () => {},
  };
  apply(fakeCtx, { workDir, settingsFile: join(workDir, 'settings.json') });
  check('apply 注册五个工具', registered.length === 5, registered.map((d) => d.name).join(', '));
  const shapeOk = registered.every(
    (d) => d.name && d.description && d.parameters?.type === 'object' && typeof d.output?.render === 'function',
  );
  check('工具定义形态完整', shapeOk);
  check('inject 声明 tools', Array.isArray(inject) && inject.includes('tools'));
}

// 2. 列设备
const devices = await listAudioInputDevices(cfg.ffmpegPath);
check('列出麦克风', devices.names.length > 0, devices.names.join(' | '));
const fallback = pickDefaultMicrophone(devices.names, cfg.virtualMicKeywords);
check('挑出默认麦克风', Boolean(fallback), fallback ?? '');

// 3. 转写
const sample = join(workDir, 'sample.wav');
await synthesizeSystem({ powershell: 'powershell.exe', text: '请仔细听，我的耳朵听见了，我们明天还是在老地方见面。', out: sample, voice: cfg.sapiVoice });
if (existsSync(sample)) {
  const asr = new AsrWorker(cfg);
  const started = Date.now();
  const result = await asr.transcribe({ wav: sample });
  if (args.has('--wake')) {
    for (const text of ['小鲸', '鲸鲸', '鲸鱼娘', '大肥鱼', '今天吃什么']) {
      await synthesizeSystem({ powershell: 'powershell.exe', text, out: sample, voice: cfg.sapiVoice });
      const heard = await asr.transcribe({ wav: sample });
      check(`唤醒匹配 ${text}`, matchWake(heard.text) === (text !== '今天吃什么'), heard.text);
    }
  }
  asr.stop();
  check(
    'whisper 转写',
    result.text.includes('耳朵') && result.text.includes('老地方'),
    `${(Date.now() - started) / 1000}s · ${result.text}`,
  );
} else {
  console.log('SKIP  转写（样本不存在）');
}

// 4. SAPI 合成到文件（不播放）
{
  const out = join(cfg.workDir, 'smoke-sapi.wav');
  const voices = await listSystemVoices('powershell.exe').catch(() => []);
  check('系统音色列表', voices.length > 0, voices.slice(0, 3).join(', '));
  await synthesizeSystem({ powershell: 'powershell.exe', text: '听与说，自检。', out, voice: cfg.sapiVoice });
  check('SAPI 合成', existsSync(out), out);
}

// 5. pcmToWav
{
  const wav = pcmToWav(Buffer.alloc(4800, 1), { sampleRate: 24000, channels: 1 });
  check(
    'pcmToWav 头正确',
    wav.subarray(0, 4).toString('ascii') === 'RIFF' && wav.readUInt32LE(24) === 24000 && wav.length === 4844,
  );
}

// 6. Breeze 合成（可选；会占显存）
if (args.has('--with-tts')) {
  const tts = new BreezeTts(cfg);
  const started = Date.now();
  const { pcm, sampleRate } = await tts.synthesize('嗯，我听见了。');
  check(
    'Breeze 合成',
    pcm.length > 24000 && sampleRate === 24000,
    `${((Date.now() - started) / 1000).toFixed(1)}s · ${(pcm.length / 48000).toFixed(2)}s 音频`,
  );
  tts.stop();
}

// 7. 真实录音（可选；环境噪声会打进来）
if (args.has('--record')) {
  const { names } = await listAudioInputDevices(cfg.ffmpegPath);
  const device = pickDefaultMicrophone(names, cfg.virtualMicKeywords);
  const out = join(cfg.workDir, 'smoke-mic.wav');
  const recorded = await recordMicrophone(cfg.ffmpegPath, { device, seconds: 2, out });
  check('录 2 秒', recorded.sizeBytes > 44000, `${recorded.durationSeconds.toFixed(2)}s · ${out}`);
  const asr = new AsrWorker(cfg);
  const result = await asr.transcribe({ wav: out });
  asr.stop();
  check('转写录音', true, result.text || '（没有语音，正常）');
}

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length === 0 ? 0 : 1);
