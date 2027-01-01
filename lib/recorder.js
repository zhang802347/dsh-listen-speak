/**
 * 麦克风：列设备、录一段。
 *
 * Windows 上走 FFmpeg 的 dshow 输入。设备名是中文也没关系——argv 直接传，
 * 不经过 shell。录出来统一成 16 kHz 单声道 16-bit，Whisper 吃这个。
 */
import { statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { run, runChecked, tail } from './proc.js';

const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;

/**
 * 列出可用的录音设备（DirectShow）。
 * @param {string} ffmpegPath
 * @returns {Promise<{names: string[], raw: string}>}
 */
export async function listAudioInputDevices(ffmpegPath) {
  const result = await run(
    ffmpegPath,
    ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
    { timeoutMs: 30_000 },
  );
  const text = `${result.stdout}\n${result.stderr}`;
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/"([^"]+)"\s+\(audio\)/);
    if (match) names.push(match[1].trim());
  }
  return { names, raw: text };
}

/**
 * 在候选设备里挑一个默认麦克风：跳过虚拟声卡，优先带「麦克风/Microphone」的。
 * @param {string[]} names
 * @param {string[]} virtualKeywords
 */
export function pickDefaultMicrophone(names, virtualKeywords) {
  if (names.length === 0) return null;
  const real = names.filter(
    (name) => !virtualKeywords.some((keyword) => name.toLowerCase().includes(keyword.toLowerCase())),
  );
  const pool = real.length > 0 ? real : names;
  const preferred = pool.find((name) => /麦克风|microphone|mic/i.test(name));
  return preferred ?? pool[0];
}

/**
 * 录一段固定时长的音频。
 * @param {string} ffmpegPath
 * @param {{device: string, seconds: number, out: string}} options
 */
export async function recordMicrophone(ffmpegPath, { device, seconds, out }) {
  const result = await run(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'dshow',
      '-i', `audio=${device}`,
      '-t', String(seconds),
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-y',
      out,
    ],
    { timeoutMs: Math.max(30_000, seconds * 1_000 + 20_000) },
  );

  if (result.code !== 0) {
    const hint = tail(result.stderr);
    throw new Error(
      `录音失败（设备「${device}」）。${hint || '设备可能被占用，或者名字传错了。'}`,
    );
  }

  let size = 0;
  try {
    size = statSync(out).size;
  } catch {
    size = 0;
  }
  if (size <= 44 + BYTES_PER_SECOND * 0.2) {
    throw new Error(`录到了 ${size} 字节，几乎是空的。检查麦克风有没有被静音、有没有被别的程序占着。`);
  }
  return { sizeBytes: size, durationSeconds: Math.max(0, (size - 44) / BYTES_PER_SECOND) };
}

export { runChecked };

// ---------------------------------------------------------------------------
// 流式：边录边算能量，说完就停。

const FRAME_BYTES = 960; // 30 ms @ 16 kHz mono s16
const FRAME_MS = 30;

// 等 DirectShow 真的释放设备，再让下一项接管。
function release(child, timer, signal, cancel, done) {
  clearTimeout(timer);
  signal?.removeEventListener('abort', cancel);
  child.once('close', done);
  if (child.pid && child.exitCode === null) child.kill();
}

/**
 * 录到「说完了」为止。
 *
 * 从 ffmpeg 的 stdout 拿裸 PCM，每 30 ms 算一次 RMS：
 * 先等开口（连续 minSpeechMs 超过阈值），再等静音（连续 silenceMs 低于阈值），
 * 到点就停。最长不超过 maxSeconds。
 *
 * @param {string} ffmpegPath
 * @param {{device: string, maxSeconds?: number, silenceMs?: number, minSpeechMs?: number, level?: number}} options
 */
export function recordUntilSilence(ffmpegPath, options) {
  const {
    device,
    maxSeconds = 12,
    silenceMs = 700,
    minSpeechMs = 300,
    preRollMs,
    level = 380,
    signal,
  } = options;

  if (signal?.aborted) {
    return Promise.resolve({
      pcm: Buffer.alloc(0),
      sampleRate: SAMPLE_RATE,
      reason: 'aborted',
      speech: false,
      durationSeconds: 0,
    });
  }

  const child = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'dshow',
      '-i', `audio=${device}`,
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-f', 's16le',
      'pipe:1',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return new Promise((resolve, reject) => {
    const chunks = [];
    let pending = Buffer.alloc(0);
    let totalBytes = 0;
    let speechStarted = false;
    let startByte = 0;
    let speechRun = 0;
    let silenceRun = 0;
    let noiseFrames = [];
    let noiseFloor = null;
    let finished = false;
    let stderrLog = '';
    const startedAt = Date.now();

    const finish = (reason) => {
      if (finished) return;
      finished = true;
      const pcm = Buffer.concat(chunks).subarray(startByte);
      release(child, timer, signal, cancel, () => resolve({
        pcm,
        sampleRate: SAMPLE_RATE,
        reason,
        speech: speechStarted,
        durationSeconds: Math.round((pcm.length / BYTES_PER_SECOND) * 100) / 100,
      }));
    };

    child.stderr.on('data', (chunk) => {
      stderrLog = tail(stderrLog + chunk.toString('utf8'), 2000);
    });
    child.on('error', (error) => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        reject(error);
      }
    });
    child.on('exit', () => {
      // ffmpeg 自己退了：把已有的交出去，别挂死。
      finish(speechStarted ? 'exit' : 'error');
    });

    const timer = setTimeout(() => finish('max'), (maxSeconds + 2) * 1000);
    timer.unref?.();

    const cancel = () => finish('aborted');
    signal?.addEventListener('abort', cancel, { once: true });

    child.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      pending = Buffer.concat([pending, chunk]);

      while (pending.length >= FRAME_BYTES) {
        const frame = pending.subarray(0, FRAME_BYTES);
        pending = pending.subarray(FRAME_BYTES);

        let sum = 0;
        for (let offset = 0; offset < frame.length; offset += 2) {
          const sample = frame.readInt16LE(offset) / 32768;
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / (frame.length / 2));

        if (noiseFloor === null) {
          noiseFrames.push(rms);
          if (noiseFrames.length >= 10) {
            const sorted = [...noiseFrames].sort((a, b) => a - b);
            noiseFloor = sorted[Math.floor(sorted.length / 2)];
          }
        }

        const threshold = Math.max(level / 32768, (noiseFloor ?? 0) * 4);
        const elapsed = Date.now() - startedAt;

        if (!speechStarted) {
          if (rms > threshold) speechRun += FRAME_MS;
          else speechRun = 0;
          if (speechRun >= minSpeechMs) {
            speechStarted = true;
            if (preRollMs) startByte = Math.max(0, totalBytes - pending.length - (preRollMs + speechRun) * 32);
          }
        } else {
          if (rms < threshold) silenceRun += FRAME_MS;
          else silenceRun = 0;
          if (silenceRun >= silenceMs) {
            finish('silence');
            return;
          }
        }

        if (elapsed >= maxSeconds * 1000) {
          finish('max');
          return;
        }
      }
    });
  });
}

/**
 * 打断时别丢字：播放期间就开着麦录，听见有人开口就回调（好让播放停下），
 * 然后继续录到他说完。返回的 pcm 从头到尾都在，插话那一下的头几个字也在。
 *
 * @param {string} ffmpegPath
 * @param {{device: string, maxMs?: number, silenceMs?: number, minSpeechMs?: number, level?: number, signal?: AbortSignal, onSpeech?: () => void}} options
 */
export function recordBargeIn(ffmpegPath, options) {
  const {
    device,
    maxMs = 15_000,
    silenceMs = 1200,
    minSpeechMs = 240,
    level = 520,
    signal,
    onSpeech,
  } = options;

  if (signal?.aborted) {
    return Promise.resolve({ pcm: Buffer.alloc(0), sampleRate: SAMPLE_RATE, speech: false, reason: 'aborted', durationSeconds: 0 });
  }

  const child = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'dshow',
      '-i', `audio=${device}`,
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-f', 's16le',
      'pipe:1',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return new Promise((resolve) => {
    const chunks = [];
    let pending = Buffer.alloc(0);
    let totalBytes = 0;
    let speechStarted = false;
    let speechRun = 0;
    let silenceRun = 0;
    let noiseFrames = [];
    let noiseFloor = null;
    let finished = false;
    const startedAt = Date.now();

    const finish = (reason) => {
      if (finished) return;
      finished = true;
      release(child, timer, signal, cancel, () => resolve({
        pcm: Buffer.concat(chunks),
        sampleRate: SAMPLE_RATE,
        speech: speechStarted,
        reason,
        durationSeconds: Math.round((totalBytes / BYTES_PER_SECOND) * 100) / 100,
      }));
    };

    child.on('error', () => finish('error'));
    child.on('exit', () => finish('exit'));

    const timer = setTimeout(() => finish('max'), maxMs + 2_000);
    timer.unref?.();
    const cancel = () => finish('aborted');
    signal?.addEventListener('abort', cancel, { once: true });

    child.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      pending = Buffer.concat([pending, chunk]);

      while (pending.length >= FRAME_BYTES) {
        const frame = pending.subarray(0, FRAME_BYTES);
        pending = pending.subarray(FRAME_BYTES);
        let sum = 0;
        for (let offset = 0; offset < frame.length; offset += 2) {
          const sample = frame.readInt16LE(offset) / 32768;
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / (frame.length / 2));

        if (noiseFloor === null) {
          noiseFrames.push(rms);
          if (noiseFrames.length >= 10) {
            const sorted = [...noiseFrames].sort((a, b) => a - b);
            noiseFloor = sorted[Math.floor(sorted.length / 2)];
          }
        }
        const threshold = Math.max(level / 32768, (noiseFloor ?? 0) * 4);

        if (!speechStarted) {
          if (rms > threshold) speechRun += FRAME_MS;
          else speechRun = 0;
          if (speechRun >= minSpeechMs) {
            speechStarted = true;
            try {
              onSpeech?.();
            } catch {
              /* 回调出错不影响录音 */
            }
          }
        } else {
          if (rms < threshold) silenceRun += FRAME_MS;
          else silenceRun = 0;
          if (silenceRun >= silenceMs) {
            finish('silence');
            return;
          }
        }

        if (Date.now() - startedAt >= maxMs) {
          finish('max');
          return;
        }
      }
    });
  });
}

export function waitForSpeech(ffmpegPath, { device, maxMs = 30_000, level = 600, signal } = {}) {
  const child = spawn(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'dshow',
      '-i', `audio=${device}`,
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-f', 's16le',
      'pipe:1',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  return new Promise((resolve) => {
    let pending = Buffer.alloc(0);
    let speechRun = 0;
    let done = false;
    const startedAt = Date.now();

    const finish = (spoken) => {
      if (done) return;
      done = true;
      release(child, timer, signal, cancel, () => resolve({ spoken, elapsedMs: Date.now() - startedAt }));
    };

    const timer = setTimeout(() => finish(false), maxMs);
    const cancel = () => finish(false);
    signal?.addEventListener('abort', cancel, { once: true });
    timer.unref?.();

    child.stdout.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= FRAME_BYTES) {
        const frame = pending.subarray(0, FRAME_BYTES);
        pending = pending.subarray(FRAME_BYTES);
        let sum = 0;
        for (let offset = 0; offset < frame.length; offset += 2) {
          const sample = frame.readInt16LE(offset) / 32768;
          sum += sample * sample;
        }
        const rms = Math.sqrt(sum / (frame.length / 2));
        if (rms > level / 32768) speechRun += FRAME_MS;
        else speechRun = 0;
        if (speechRun >= 240) {
          finish(true);
          return;
        }
      }
    });

    child.on('error', () => finish(false));
    child.on('exit', () => finish(false));
  });
}
