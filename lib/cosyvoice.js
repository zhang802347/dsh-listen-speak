/**
 * 嘴之二：本机 CosyVoice3（Feiyu 音色包）。
 *
 * 比 Breeze 省显存、快很多：0.5B 模型，零样本克隆，一句一两秒。
 * 服务是 D:\CosyVoice-src\CosyVoice-main\feiyu_server.py，一次加载，按句合成。
 * 参考音不给就用包里自带的 cute 音色。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tail } from './proc.js';

export class CosyTts {
  constructor(config) {
    this.config = config;
    this.child = null;
    this.starting = null;
    this.stderrLog = '';
    this.owned = false;
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.config.cosyPort}`;
  }

  async #ping() {
    try {
      const response = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(2_000) });
      return response.ok;
    } catch {
      return false;
    }
  }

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
    if (!existsSync(cfg.cosyPython)) {
      throw new Error(`找不到 CosyVoice 的 Python：${cfg.cosyPython}（在设置里改 cosyPython）`);
    }
    const script = `${cfg.cosyDir}\\feiyu_server.py`;
    if (!existsSync(script)) throw new Error(`找不到 ${script}`);

    this.stderrLog = '';
    const child = spawn(
      cfg.cosyPython,
      [script, '--port', String(cfg.cosyPort), '--style', cfg.cosyStyle],
      {
        cwd: cfg.cosyDir,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUNBUFFERED: '1',
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.owned = true;
    child.stdout.on('data', (chunk) => {
      this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 4000);
    });
    child.stderr.on('data', (chunk) => {
      this.stderrLog = tail(this.stderrLog + chunk.toString('utf8'), 4000);
    });
    child.on('exit', (code) => {
      if (this.child === child) {
        this.child = null;
        this.owned = false;
      }
      this.exitCode = code;
    });

    const deadline = Date.now() + cfg.cosyStartTimeoutMs;
    while (Date.now() < deadline) {
      if (await this.#ping()) return;
      if (this.child === null) {
        throw new Error(
          `CosyVoice 服务退出了（退出码 ${this.exitCode ?? '?'}）。${tail(this.stderrLog, 800)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    this.stop();
    throw new Error(`CosyVoice 服务没起来。${tail(this.stderrLog, 800)}`);
  }

  /**
   * 合成一句。
   * @param {string} text
   * @param {{refAudio?: string, refText?: string, speed?: number}} options
   * @returns {Promise<{wav: Buffer, seconds: number}>}
   */
  async synthesize(text, options = {}) {
    const cfg = this.config;
    await this.ensureServer();

    const body = { text, speed: options.speed ?? cfg.cosySpeed };
    if (options.refAudio) body.ref_audio = options.refAudio;
    if (options.refText) body.ref_text = options.refText;

    const response = await fetch(`${this.baseUrl}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.ttsTimeoutMs),
    });
    if (!response.ok) {
      const detail = tail(await response.text().catch(() => ''), 600);
      throw new Error(`CosyVoice 合成失败（HTTP ${response.status}）。${detail}`);
    }
    const wav = Buffer.from(await response.arrayBuffer());
    if (wav.length < 1_000) throw new Error('CosyVoice 返回的音频几乎是空的。');
    return { wav, seconds: 0 };
  }

  stop() {
    if (this.child && this.owned) {
      try {
        this.child.kill();
      } catch {
        /* 已退出 */
      }
    }
    this.child = null;
    this.owned = false;
  }
}
