/**
 * 嘴：Breeze TTS 的常驻流式服务。
 *
 * `python -m breeze_infer.api` 起一个单并发 HTTP 服务，POST /v1/audio/speech
 * 直接回 24 kHz 单声道 s16le 的 PCM。模型加载很慢（几十秒到两分钟），
 * 所以进程常驻；第一次说话时才起，之后复用。
 *
 * 如果本机已经有人在 7860 端口跑着同样的服务，就直接用，不抢来管。
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tail } from './proc.js';

const PCM_SAMPLE_RATE = 24_000;

export class BreezeTts {
  /**
   * @param {ReturnType<import('./config.js').resolveConfig>} config
   */
  constructor(config) {
    this.config = config;
    this.child = null;
    this.owned = false;
    this.starting = null;
    this.stderrLog = '';
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.config.ttsPort}`;
  }

  async #ping() {
    try {
      const response = await fetch(`${this.baseUrl}/v1/model`, {
        signal: AbortSignal.timeout(2_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** 确保服务可用；已经跑着的外部服务直接复用。 */
  async ensureServer() {
    if (await this.#ping()) return;
    if (this.starting) return this.starting;

    this.starting = this.#start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async #start() {
    const cfg = this.config;
    this.stderrLog = '';
    const child = spawn(
      cfg.ttsPython,
      ['-m', 'breeze_infer.api', cfg.ttsModel, '--host', '127.0.0.1', '--port', String(cfg.ttsPort)],
      {
        cwd: cfg.ttsDir,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.owned = true;

    child.stderr.on('data', (chunk) => {
      this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 6000);
    });
    child.stdout.on('data', (chunk) => {
      this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 6000);
    });
    child.on('exit', (code) => {
      if (this.child === child) {
        this.child = null;
        this.owned = false;
      }
      this.exitCode = code;
    });

    const deadline = Date.now() + cfg.ttsStartTimeoutMs;
    while (Date.now() < deadline) {
      if (await this.#ping()) return;
      if (this.child === null) {
        throw new Error(
          `语音合成服务退出了（退出码 ${this.exitCode ?? '?'}）。${tail(this.stderrLog, 800)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    this.stop();
    throw new Error(
      `语音合成服务 ${Math.round(cfg.ttsStartTimeoutMs / 1000)} 秒没起来。${tail(this.stderrLog, 600)}`,
    );
  }

  /**
   * 合成为 PCM（不是文件）。
   * @param {string} text
   * @param {string} [style]
   */
  async synthesize(text, style) {
    const cfg = this.config;
    await this.ensureServer();

    const form = new FormData();
    form.set('text', text);
    form.set('instruction', style || cfg.ttsStyle);
    form.set('cfg_scale', String(cfg.ttsCfgScale));

    return this.#post(form);
  }

  /**
   * 用参考录音克隆音色念一段话。
   * @param {string} text
   * @param {{audioPath: string, refText: string, style?: string}} reference
   */
  async synthesizeClone(text, reference) {
    await this.ensureServer();

    const form = new FormData();
    form.set('text', text);
    form.set('ref_text', reference.refText);
    // 克隆走的是没有 negative prompt 的模板，cfg_scale 必须 1；大于 1 服务端直接 500。
    form.set('cfg_scale', '1');
    if (reference.style) form.set('instruction', reference.style);
    const audio = readFileSync(reference.audioPath);
    form.set('ref_audio', new Blob([audio], { type: 'audio/wav' }), 'reference.wav');

    return this.#post(form);
  }

  async #post(form) {
    const cfg = this.config;
    const response = await fetch(`${this.baseUrl}/v1/audio/speech`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(cfg.ttsTimeoutMs),
    });
    if (!response.ok) {
      const detail = tail(await response.text().catch(() => ''), 600);
      throw new Error(`语音合成失败（HTTP ${response.status}）。${detail}`);
    }
    const pcm = Buffer.from(await response.arrayBuffer());
    if (pcm.length < 2_000) {
      throw new Error('语音合成返回的音频几乎是空的，换个短句试试。');
    }
    return { pcm, sampleRate: PCM_SAMPLE_RATE };
  }

  stop() {
    if (this.child && this.owned) {
      try {
        this.child.kill();
      } catch {
        /* 已经退出 */
      }
    }
    this.child = null;
    this.owned = false;
  }
}
