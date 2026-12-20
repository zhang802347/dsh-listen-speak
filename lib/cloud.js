/**
 * 云端：任何兼容 OpenAI 接口的语音服务。
 *
 * 嘴：POST {base}/audio/speech   {model, input, voice, response_format:'wav'}
 * 耳：POST {base}/audio/transcriptions  multipart file + model
 *
 * Key 只放在本机 settings.json 里，请求直接发给用户填的地址，不经过我们。
 * 没有 Key 就报一条能看懂的错误，不瞎猜。
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { tail } from './proc.js';

function base(value) {
  return String(value || '').replace(/\/+$/, '');
}

export class CloudTts {
  constructor(config) {
    this.config = config;
  }

  get ready() {
    return Boolean(this.config.cloudKey && this.config.cloudBaseUrl);
  }

  /**
   * @param {string} text
   * @param {{voice?: string, model?: string}} options
   */
  async synthesize(text, options = {}) {
    const cfg = this.config;
    if (!this.ready) {
      throw new Error('云端还没配 Key：在设置里填 cloudKey（和 cloudBaseUrl）。');
    }
    const body = {
      model: options.model || cfg.cloudModel,
      input: text,
      voice: options.voice || cfg.cloudVoice,
      response_format: 'wav',
    };
    if (Number.isFinite(options.speed) && Math.abs(options.speed - 1) > 0.005) {
      body.speed = Math.min(4, Math.max(0.25, options.speed));
    }
    const response = await fetch(`${base(cfg.cloudBaseUrl)}/audio/speech`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${cfg.cloudKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(cfg.ttsTimeoutMs),
    });
    if (!response.ok) {
      const detail = tail(await response.text().catch(() => ''), 600);
      throw new Error(`云端语音合成失败（HTTP ${response.status}）。${detail}`);
    }
    const wav = Buffer.from(await response.arrayBuffer());
    if (wav.length < 1_000) throw new Error('云端返回的音频几乎是空的。');
    return { wav };
  }
}

export class CloudAsr {
  constructor(config) {
    this.config = config;
  }

  get ready() {
    return Boolean(this.config.cloudAsrKey && this.config.cloudAsrBaseUrl);
  }

  /**
   * @param {string} wavPath
   * @param {{language?: string, model?: string}} options
   */
  async transcribe(wavPath, options = {}) {
    const cfg = this.config;
    if (!this.ready) {
      throw new Error('云端听写还没配 Key：在设置里填 asrCloudKey（和 asrCloudBaseUrl）。');
    }
    const form = new FormData();
    form.set('model', options.model || cfg.cloudAsrModel);
    if (options.language) form.set('language', options.language);
    const audio = readFileSync(wavPath);
    form.set('file', new Blob([audio], { type: 'audio/wav' }), basename(wavPath));

    const response = await fetch(`${base(cfg.cloudAsrBaseUrl)}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.cloudAsrKey}` },
      body: form,
      signal: AbortSignal.timeout(cfg.asrTimeoutMs),
    });
    if (!response.ok) {
      const detail = tail(await response.text().catch(() => ''), 600);
      throw new Error(`云端听写失败（HTTP ${response.status}）。${detail}`);
    }
    const payload = await response.json().catch(() => ({}));
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    return { text, durationSeconds: 0, elapsedSeconds: 0 };
  }
}
