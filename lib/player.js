/**
 * 常驻播放器：一个 PowerShell 进程反复放 wav。
 *
 * 每句都去起一个 powershell 要 1.5 秒，切句播放会一顿一顿的；这个进程只在
 * 说话期间活着，一句一句喂文件，播完回 done。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tail } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'scripts', 'player.ps1');

export class Player {
  /** @param {string} powershell */
  constructor(powershell) {
    this.powershell = powershell;
    this.child = null;
    this.ready = null;
    this.waiting = null;
    this.stderr = '';
  }

  start() {
    if (this.ready) return this.ready;
    const child = spawn(
      this.powershell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.stderr = '';

    this.ready = new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error('播放器起不来。')), 20_000);
      timer.unref?.();

      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line === 'ready') {
            clearTimeout(timer);
            resolve(true);
          } else if (line === 'done') {
            this.waiting?.resolve(true);
            this.waiting = null;
          } else if (line.startsWith('error')) {
            this.waiting?.reject(new Error(`播放失败：${line.slice(6).trim()}`));
            this.waiting = null;
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        this.stderr = tail(this.stderr + chunk.toString('utf8'), 2000);
      });
      child.stdin.on('error', () => {});
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('exit', () => {
        clearTimeout(timer);
        reject(abortError());
        this.child = null;
        this.ready = null;
        this.waiting?.reject(new Error(`播放器退出了。${this.stderr}`));
        this.waiting = null;
      });
    });
    return this.ready;
  }

  /**
   * 放一个文件，播完 resolve；signal 一断就把进程杀掉。
   * @param {string} wavPath
   * @param {{signal?: AbortSignal, timeoutMs?: number}} options
   */
  async play(wavPath, options = {}) {
    await this.start();
    const { signal, timeoutMs = 300_000 } = options;
    if (signal?.aborted) throw abortError();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('播放超时。'));
      }, timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        clearTimeout(timer);
        this.waiting = null;
        this.stop();
        reject(abortError());
      };

      this.waiting = {
        resolve: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(true);
        },
        reject: (error) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      };

      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.child?.stdin.write(`${wavPath}\n`);
    });
  }

  stop() {
    if (this.child) {
      try {
        this.child.stdin.end('quit\n');
        this.child.kill();
      } catch {
        /* 已退出 */
      }
    }
    this.child = null;
    this.ready = null;
  }
}

function abortError() {
  const error = new Error('播放被打断。');
  error.code = 'ABORTED';
  return error;
}
