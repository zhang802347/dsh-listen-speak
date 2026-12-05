/**
 * 放声音。
 *
 * 用 Windows 自带的 SoundPlayer（PowerShell PlaySync）：不需要 SDL，不会弹窗，
 * 是阻塞的，播完才返回；要打断就 kill 掉这个进程，声音立刻停。
 * ffplay 在这台机器上一跑就崩（0xC0000005），不用它。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, tail } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAY_SCRIPT = join(HERE, '..', 'scripts', 'play.ps1');

/**
 * @param {string} powershell
 * @param {string} wavPath
 * @param {{timeoutMs?: number, signal?: AbortSignal}} options
 */
export function playWav(powershell, wavPath, options = {}) {
  const { timeoutMs = 300_000, signal } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PLAY_SCRIPT, '-Wav', wavPath],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );

    let stderr = '';
    let finished = false;
    child.stderr.on('data', (chunk) => {
      stderr = tail(stderr + chunk.toString('utf8'), 2000);
    });

    const stop = (reason) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
      if (reason === 'aborted') {
        const error = new Error('播放被打断。');
        error.code = 'ABORTED';
        reject(error);
      } else {
        resolve({ played: true });
      }
    };

    const timer = setTimeout(() => {
      stop('timeout');
    }, timeoutMs);
    timer.unref?.();

    if (signal) {
      if (signal.aborted) {
        stop('aborted');
        return;
      }
      signal.addEventListener('abort', () => stop('aborted'), { once: true });
    }

    child.on('error', (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (code === 0) resolve({ played: true });
      else reject(new Error(`播放失败（退出码 ${code}）。${stderr}`));
    });
  });
}

/** 播放器能不能用：PowerShell 起得来就算能。 */
export async function checkPlayback(powershell) {
  const result = await run(powershell, ['-NoProfile', '-Command', 'exit 0'], {
    timeoutMs: 20_000,
  }).catch(() => null);
  return Boolean(result && result.code === 0);
}
