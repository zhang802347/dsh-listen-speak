/**
 * 语气进程：emotion2vec 的 ONNX 版，约 370MB，第一次用时自动下。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tail } from './proc.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = join(HERE, '..', 'python', 'emotion_worker.py');
const REPO = 'https://hf-mirror.com/ykevinc/emotion2vec-plus-base-onnx/resolve/main';

export class EmotionWorker {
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
    const dir = this.config.emotionModelDir;
    const files = [
      ['model.onnx', this.config.emotionModel],
      ['classifier.bin', this.config.emotionClassifier],
      ['labels.txt', this.config.emotionLabels],
    ];
    mkdirSync(dir, { recursive: true });
    for (const [name, path] of files) {
      if (existsSync(path)) continue;
      const response = await fetch(`${REPO}/${name}`, { signal: AbortSignal.timeout(900_000) });
      if (!response.ok) throw new Error(`语气模型下载失败（${name}，HTTP ${response.status}）`);
      writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    }
    return dir;
  }

  async #start() {
    const cfg = this.config;
    await this.#ensureModel();
    const child = spawn(
      cfg.asrPython,
      [
        WORKER,
        '--model', cfg.emotionModel,
        '--classifier', cfg.emotionClassifier,
        '--labels', cfg.emotionLabels,
        '--threads', '4',
      ],
      {
        cwd: join(HERE, '..'),
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.stderrLog = '';

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('语气进程 120 秒没起来。'));
      }, 120_000);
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
            settle(reject, new Error(`语气起不来：${message.error}`));
          } else {
            const request = this.pending.get(message.id);
            if (!request) continue;
            this.pending.delete(message.id);
            clearTimeout(request.timer);
            if (message.ok) {
              request.resolve({
                label: message.label,
                score: message.score,
                scores: message.scores || {},
              });
            } else {
              request.reject(new Error(`语气失败：${message.error}`));
            }
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 2000);
      });
      child.on('exit', (code) => {
        const error = new Error(`语气进程退出了（${code}）。${tail(this.stderrLog, 400)}`);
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

  /** @param {string} wav */
  async analyze(wav) {
    await this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('语气超时。'));
      }, 60_000);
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
      request.reject(new Error('语气进程已停止。'));
    }
    this.pending.clear();
  }
}
