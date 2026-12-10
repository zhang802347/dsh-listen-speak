/**
 * 声纹进程：跟 asr_worker 一样常驻，模型只加载一次（约 0.6 秒）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tail } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, '..', 'python', 'speaker_worker.py');
const MODEL_URL =
  'https://hf-mirror.com/csukuangfj/speaker-embedding-models/resolve/main/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx';

export class SpeakerWorker {
  constructor(config) {
    this.config = config;
    this.child = null;
    this.ready = null;
    this.readySent = false;
    this.pending = new Map();
    this.nextId = 1;
    this.stderrLog = '';
  }

  async ensure() {
    if (this.ready) return this.ready;
    this.ready = this.#start();
    this.ready.catch(() => {
      this.ready = null;
    });
    return this.ready;
  }

  async #ensureModel() {
    const path = this.config.speakerModel;
    if (existsSync(path)) return path;
    mkdirSync(dirname(path), { recursive: true });
    const response = await fetch(MODEL_URL, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`声纹模型下载失败（HTTP ${response.status}）`);
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    return path;
  }

  async #start() {
    const cfg = this.config;
    const modelPath = await this.#ensureModel();
    const child = spawn(
      cfg.asrPython,
      [WORKER, '--model', modelPath, '--threads', '2'],
      {
        cwd: join(HERE, '..'),
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
        },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.stderrLog = '';

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('声纹进程 60 秒没起来。'));
      }, 60_000);
      timer.unref?.();

      const settle = (fn, value) => {
        clearTimeout(timer);
        fn(value);
      };

      let buffer = '';
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (!line) continue;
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
            settle(reject, new Error(`声纹起不来：${message.error}`));
          } else {
            const request = this.pending.get(message.id);
            if (!request) continue;
            this.pending.delete(message.id);
            clearTimeout(request.timer);
            if (message.ok) request.resolve(message.embedding);
            else request.reject(new Error(`声纹失败：${message.error}`));
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 2000);
      });
      child.on('exit', (code) => {
        const error = new Error(`声纹进程退出了（${code}）。${tail(this.stderrLog, 400)}`);
        if (!this.readySent) settle(reject, error);
        for (const [, request] of this.pending) request.reject(error);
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

  /** @param {string} wav @returns {Promise<number[]>} */
  async embed(wav) {
    await this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('声纹超时。'));
      }, 30_000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.child?.stdin.write(`${JSON.stringify({ id, wav })}\n`);
    });
  }

  stop() {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        /* 已退出 */
      }
    }
    this.child = null;
    this.ready = null;
    this.readySent = false;
    for (const [, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new Error('声纹进程已停止。'));
    }
    this.pending.clear();
  }
}
