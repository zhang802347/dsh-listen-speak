/**
 * 语音识别：常驻一个 Python 进程，模型只加载一次。
 *
 * large-v3-turbo 在 CPU 上加载要几秒到十几秒，每说一句都重跑一遍没法用；
 * 所以这里第一次调用时起进程，之后走 stdin/stdout 的 JSON 行协议。
 * 进程异常退出时，下一次调用会自动重起。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tail } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, '..', 'python', 'asr_worker.py');

export class AsrWorker {
  /**
   * @param {ReturnType<import('./config.js').resolveConfig>} config
   */
  constructor(config) {
    this.config = config;
    this.child = null;
    this.ready = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stderrLog = '';
    this.readySent = false;
  }

  /** 起进程并等模型加载完；重复调用复用同一个 promise。 */
  async ensure() {
    if (this.ready) return this.ready;
    const ready = this.ready = this.#start();
    ready.catch(() => {
      if (this.ready === ready) this.ready = null;
    });
    return this.ready;
  }

  #start() {
    const cfg = this.config;
    const args = [
      WORKER,
      '--model', cfg.asrModel,
      '--device', cfg.asrDevice,
      '--compute-type', cfg.asrComputeType,
      '--download-root', cfg.modelDownloadRoot,
    ];
    if (cfg.asrThreads > 0) args.push('--threads', String(cfg.asrThreads));

    const pathParts = [
      ...cfg.cudaDllDirs.filter(Boolean),
      process.env.PATH ?? '',
    ];
    const env = {
      PATH: pathParts.join(';'),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
      HF_ENDPOINT: cfg.hfEndpoint,
      HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    };

    const child = spawn(cfg.asrPython, args, {
      cwd: join(HERE, '..'),
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.stderrLog = '';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error(`语音识别进程 ${Math.round(cfg.asrTimeoutMs / 1000)} 秒内没准备好。`));
      }, cfg.asrTimeoutMs);
      timer.unref?.();

      const settle = (fn, value) => {
        clearTimeout(timer);
        fn(value);
      };

      let buffered = '';
      child.stdout.on('data', (chunk) => {
        if (child !== this.child) return;
        buffered += chunk.toString('utf8');
        let index;
        while ((index = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, index).trim();
          buffered = buffered.slice(index + 1);
          if (line === '') continue;
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (message.event === 'ready') {
            this.readySent = true;
            settle(resolve, true);
          } else if (message.event === 'error' && !this.readySent) {
            settle(reject, new Error(`语音识别起不来：${message.error}`));
          } else {
            this.#settleRequest(message);
          }
        }
      });

      child.stdin.on('error', () => {});
      child.stdout.on('error', () => {});
      child.stderr.on('data', (chunk) => {
        this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 4000);
      });

      child.on('exit', (code) => {
        if (child !== this.child) return settle(reject, new Error('语音识别进程已停止。'));
        const error = new Error(
          `语音识别进程退出了（退出码 ${code}）。${tail(this.stderrLog, 800)}`,
        );
        if (!this.readySent) settle(reject, error);
        for (const [, request] of this.pending) {
          clearTimeout(request.timer);
          request.reject(error);
        }
        this.pending.clear();
        this.child = null;
        this.ready = null;
        this.readySent = false;
      });

      child.on('error', (error) => {
        if (!this.readySent) settle(reject, error);
      });
    });
  }

  #settleRequest(message) {
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.ok) {
      request.resolve({
        text: String(message.text ?? '').trim(),
        segments: Array.isArray(message.segments) ? message.segments : [],
        durationSeconds: Number(message.duration ?? 0),
        elapsedSeconds: Number(message.elapsed ?? 0),
      });
    } else {
      request.reject(new Error(`识别失败：${message.error ?? '未知错误'}`));
    }
  }

  /**
   * 把一段 wav 转成文字。
   * @param {{wav: string, language?: string, prompt?: string, beamSize?: number}} request
   */
  async transcribe({ wav, language, prompt, beamSize }) {
    await this.ensure();
    const cfg = this.config;
    const id = this.nextId++;
    const payload = {
      id,
      wav,
      language: language || cfg.language,
      prompt: prompt || cfg.initialPrompt,
      beam_size: beamSize ?? cfg.beamSize,
      vad: cfg.vadFilter,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`识别超时（${Math.round(cfg.asrTimeoutMs / 1000)} 秒）。`));
      }, cfg.asrTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.child?.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  stop() {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        /* 已经退出了 */
      }
    }
    this.child = null;
    this.ready = null;
    this.readySent = false;
    for (const [, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new Error('语音识别进程已停止。'));
    }
    this.pending.clear();
  }
}
