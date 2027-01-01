/**
 * 听与说的执行体：工具和设置面板共用同一套逻辑。
 *
 * 麦克风和音箱是独占资源，所有操作排一条队；设置改了先落盘，再重新解析配置。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { matchWake } from './wake.js';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { resolveConfig } from './config.js';
import { AsrWorker } from './asr.js';
import { BreezeTts } from './tts.js';
import { CosyTts } from './cosyvoice.js';
import { CloudTts, CloudAsr } from './cloud.js';
import { SpeakerWorker } from './speaker-worker.js';
import { EmotionWorker } from './emotion-worker.js';
import {
  addSpeaker,
  listSpeakers,
  matchSpeaker,
  reinforceSpeaker,
  removeSpeaker,
} from './speakers.js';
import {
  listAudioInputDevices,
  pickDefaultMicrophone,
  recordMicrophone,
  recordUntilSilence,
  recordBargeIn,
  waitForSpeech,
} from './recorder.js';
import { checkPlayback } from './play.js';
import { Player } from './player.js';
import { synthesizeSystem, listSystemVoices } from './sapi.js';
import { pcmToWav, wavDuration } from './wav.js';
import { BREEZE_VOICES, resolveVoice } from './voices.js';
import { addClone, inboxDir, listClones, removeClone } from './clones.js';
import { run } from './proc.js';
import {
  defaultSettingsFile,
  pickEditable,
  readSettings,
  writeSettings,
} from './settings.js';

const timestamp = () => new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const asString = (value) => (typeof value === 'string' ? value.trim() : '');
const asNumber = (value, fallback) => {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};

/**
 * 按标点切句，给「边合成边放」用。
 *
 * 先在句号、问号、分号处断开；太碎的（两个字以内）并回上一句；
 * 一句话超过 60 字再找逗号断一次。
 * @param {string} text
 */
export function splitClauses(text) {
  const parts = text.replace(/\s+/g, ' ').match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) ?? [text];
  const sentences = [];
  for (const part of parts) {
    const piece = part.trim();
    if (!piece) continue;
    if (piece.length <= 2 && sentences.length > 0) {
      sentences[sentences.length - 1] += piece;
      continue;
    }
    sentences.push(piece);
  }

  const clauses = [];
  for (const sentence of sentences) {
    if (sentence.length <= 60) {
      clauses.push(sentence);
      continue;
    }
    let rest = sentence;
    while (rest.length > 60) {
      const comma = rest.lastIndexOf('，', 60);
      const cut = comma > 20 ? comma + 1 : 60;
      clauses.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) clauses.push(rest);
  }
  return clauses.length > 0 ? clauses.slice(0, 12) : [text];
}

export class ListeningEngine {
  /**
   * @param {Record<string, unknown>} patchConfig 组合包里的 config（安装配置）
   */
  constructor(patchConfig = {}) {
    this.patchConfig = patchConfig && typeof patchConfig === 'object' ? patchConfig : {};
    this.settingsFile = asString(this.patchConfig.settingsFile) || defaultSettingsFile();
    this.fileSettings = readSettings(this.settingsFile);
    this.cfg = resolveConfig({ ...this.patchConfig, ...this.fileSettings });
    mkdirSync(this.cfg.workDir, { recursive: true });
    this.asr = new AsrWorker(this.cfg);
    this.tts = new BreezeTts(this.cfg);
    this.cosy = new CosyTts(this.cfg);
    this.cloud = new CloudTts(this.cfg);
    this.cloudAsr = new CloudAsr(this.cfg);
    this.speaker = new SpeakerWorker(this.cfg);
    this.emotion = new EmotionWorker(this.cfg);
    /** 最近认过的人：面板上那个小窗。 */
    this.recognitions = [];

    let chain = Promise.resolve();
    this.queued = 0;
    this.serial = (task, owner) => {
      if (this.closed || (this.call && owner !== this.call)) return Promise.reject(new Error('正在通话，请先挂断。'));
      this.pauseWake();
      this.queued++;
      const next = chain.then(() => {
        if (this.closed) throw new Error('插件已关闭。');
        owner?.signal.throwIfAborted();
        return task();
      }).finally(() => {
        this.queued--;
        this.scheduleWake(600);
      });
      chain = next.catch(() => {});
      return next;
    };
    this.drain = () => chain;
    this.enqueueWake = task => { chain = chain.then(task).catch(() => {}); };

    // 面板上的实时状态：待机 / 在听 / 在想 / 在说
    this._status = { state: 'idle', since: Date.now(), detail: '' };
  }

  /** 改状态，只有真的变了才重置计时。 */
  setStatus(state, detail = '') {
    if (this._status.state === state && this._status.detail === detail) return;
    this._status = { state, since: Date.now(), detail };
  }

  get status() {
    return { ...this._status, elapsedMs: Date.now() - this._status.since,
      inCall: Boolean(this.call), wakeEnabled: this.cfg.wakeEnabled, wakeError: this.wakeError || '' };
  }

  pauseWake() {
    clearTimeout(this.wakeTimer);
    this.wakeAbort?.abort();
  }

  bindWake(callback) {
    this.pauseWake();
    this.onWake = callback;
    this.scheduleWake();
  }

  scheduleWake(delay = 0) {
    if (!this.onWake || this.closed || !this.cfg.wakeEnabled || this.call || this.queued) return;
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => {
      const token = new AbortController();
      this.wakeAbort = token;
      // 只占队列一段；命中后先释放队列，再走普通通话。
      this.enqueueWake(async () => {
        let retry = 100;
        try {
          if (token.signal.aborted) return;
          const hit = await this.detectWake(token.signal);
          if (token.signal.aborted) return;
          this.wakeError = '';
          if (hit) {
            this.wakeAbort = null;
            this.onWake().catch(() => { this.wakeError = '接通失败，请检查会话、听写和音色。'; });
          }
        } catch (error) {
          if (!token.signal.aborted) {
            this.wakeError = `监听失败，10 秒后重试：${String(error.message).slice(0, 120)}`;
            retry = 10000;
          }
        } finally {
          if (this.wakeAbort === token) this.wakeAbort = null;
          this.setStatus('idle');
          if (!token.signal.aborted) this.scheduleWake(retry);
        }
      });
    }, delay);
    this.wakeTimer.unref?.();
  }

  // 提示音不合成人声，也不开打断录音，避免把自己的回应当作问题。
  async acknowledge(signal) {
    const player = new Player(await this.ps());
    signal.throwIfAborted();
    const wav = join(this.cfg.workDir, `cue-${randomUUID()}.wav`);
    const pcm = Buffer.alloc(6400);
    for (let i = 0; i < 3200; i++) {
      pcm.writeInt16LE(Math.round(6000 * Math.sin(Math.PI * i / 3200) * Math.sin(2 * Math.PI * 880 * i / 16000)), i * 2);
    }
    try {
      writeFileSync(wav, pcmToWav(pcm, { sampleRate: 16000, channels: 1 }));
      await player.play(wav, { signal, timeoutMs: 5000 });
    } finally {
      player.stop();
      rmSync(wav, { force: true });
    }
  }

  recordWake(options) {
    return recordUntilSilence(this.cfg.ffmpegPath, options);
  }

  async detectWake(signal, maxSeconds = 30) {
    const device = await this.pickDevice('');
    signal.throwIfAborted();
    this.setStatus('standby', '本地等唤醒词');
    const clip = await this.recordWake({
      device, signal, maxSeconds, silenceMs: 510, minSpeechMs: 120, preRollMs: 450,
    });
    signal.throwIfAborted();
    if (clip.reason === 'error' || !clip.pcm.length) throw new Error('麦克风没有输入，请检查设备。');
    if (!clip.speech || clip.reason !== 'silence' || clip.durationSeconds > 6) return false;
    this.setStatus('standby', '本地核对唤醒词');
    const wav = join(this.cfg.workDir, `wake-${randomUUID()}.wav`);
    const cancel = () => this.asr.stop();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      writeFileSync(wav, pcmToWav(clip.pcm, { sampleRate: clip.sampleRate, channels: 1 }));
      const result = await this.asr.transcribe({ wav, language: this.cfg.language });
      return matchWake(result.text, this.cfg.wakeWords);
    } finally {
      signal.removeEventListener('abort', cancel);
      rmSync(wav, { force: true });
    }
  }

  async testWake() {
    return this.serial(async () => {
      const token = new AbortController();
      this.testAbort = token;
      try { return { matched: await this.detectWake(token.signal, 8) }; }
      finally { this.testAbort = null; this.setStatus('idle'); }
    });
  }

  async withCall(automatic, runCall) {
    if (this.closed || this.call) throw new Error('无法重复呼叫。');
    this.pauseWake();
    this.testAbort?.abort();
    const call = new AbortController();
    this.call = call;
    this.automatic = automatic;
    try {
      await this.drain();
      call.signal.throwIfAborted();
      return await runCall(call);
    } catch (error) {
      if (!call.signal.aborted) throw error;
      return { spoken: false, turns: [], endedBy: '你挂断了' };
    } finally {
      this.pendingAudio = null;
      this.call = null;
      if (this.automatic && !this.cfg.wakeEnabled) this.asr.stop();
      this.automatic = false;
      this.setStatus('idle');
      this.scheduleWake(900);
    }
  }

  get config() {
    return this.cfg;
  }

  /** 面板能看到的设置。Key 只回「有没有配」，不回原文。 */
  settingsSnapshot() {
    return {
      micDevice: this.cfg.micDevice,
      ttsEngine: this.cfg.ttsEngine,
      ttsVoiceId: this.cfg.ttsVoiceId,
      voiceSessionId: this.cfg.voiceSessionId,
      wakeEnabled: this.cfg.wakeEnabled,
      wakeWords: this.cfg.wakeWords,
      ttsStyle: this.cfg.ttsStyle,
      recordSeconds: this.cfg.recordSeconds,
      language: this.cfg.language,
      maxRecordSeconds: this.cfg.maxRecordSeconds,
      asrDevice: this.cfg.asrDevice,
      asrModel: this.cfg.asrModel,
      asrProvider: this.cfg.asrProvider,
      recognizeVoices: this.cfg.recognizeVoices,
      recognizeEmotion: this.cfg.recognizeEmotion,
      toneAdapt: this.cfg.toneAdapt,
      speakerAccept: this.cfg.speakerAccept,
      speakerMargin: this.cfg.speakerMargin,
      cloudBaseUrl: this.cfg.cloudBaseUrl,
      cloudModel: this.cfg.cloudModel,
      cloudVoice: this.cfg.cloudVoice,
      cloudKeySet: Boolean(this.cfg.cloudKey),
      cloudAsrBaseUrl: this.cfg.cloudAsrBaseUrl,
      cloudAsrModel: this.cfg.cloudAsrModel,
      cloudAsrKeySet: Boolean(this.cfg.cloudAsrKey),
      settingsFile: this.settingsFile,
    };
  }

  /** 改设置：落盘、重新解析、按需要停掉不再用的嗓子。 */
  applySettings(patch) {
    const clean = { ...(patch && typeof patch === 'object' ? patch : {}) };
    // Key 输入框留空 = 不改，不要把已经存好的冲掉。
    if (!asString(clean.cloudKey)) delete clean.cloudKey;
    if (!asString(clean.cloudAsrKey)) delete clean.cloudAsrKey;
    const next = writeSettings(this.settingsFile, pickEditable(clean));
    this.fileSettings = next;
    const previousEngine = this.cfg.ttsEngine;
    const previousAsr = `${this.cfg.asrDevice}/${this.cfg.asrModel}`;
    this.cfg = resolveConfig({ ...this.patchConfig, ...this.fileSettings });
    this.asr.config = this.cfg;
    this.tts.config = this.cfg;
    this.cosy.config = this.cfg;
    this.cloud.config = this.cfg;
    this.cloudAsr.config = this.cfg;
    this.speaker.config = this.cfg;
    this.emotion.config = this.cfg;
    this.voiceCache = null;
    this._ps = null;
    if (`${this.cfg.asrDevice}/${this.cfg.asrModel}` !== previousAsr) {
      // 换设备或换模型：让听写进程下次重起。
      this.asr.stop();
    }
    if (previousEngine !== this.cfg.ttsEngine) {
      // 三个嗓子都吃资源，切走就把旧的关掉。
      this.tts.stop();
      this.cosy.stop();
    }
    this.pauseWake();
    this.wakeError = '';
    if (!this.cfg.wakeEnabled && clean.wakeEnabled === false) {
      this.testAbort?.abort();
      if (this.automatic) this.requestVoiceStop();
      if (!this.queued && !this.call) this.asr.stop();
    }
    this.scheduleWake();
    return this.settingsSnapshot();
  }

  async devices() {
    const { names } = await listAudioInputDevices(this.cfg.ffmpegPath);
    const fallback = pickDefaultMicrophone(names, this.cfg.virtualMicKeywords);
    return { devices: names, default: fallback ?? '' };
  }

  async pickDevice(requested) {
    const { devices: names, default: fallback } = await this.devices();
    const device = asString(requested) || this.cfg.micDevice || fallback;
    if (!device) throw new Error('没有可用的麦克风。插一个，再用 ear_devices 看看认没认出来。');
    if (names.length > 0 && !names.includes(device)) {
      throw new Error(`没有叫「${device}」的麦克风。现有：${names.join('；')}`);
    }
    return device;
  }

  /**
   * 听一段。
   * @param {{seconds?: number, device?: string, language?: string, untilSilence?: boolean}} options
   */
  async listen({ seconds, device: requestedDevice, language, untilSilence, silenceMs } = {}, owner) {
    return this.serial(async () => {
      const device = await this.pickDevice(requestedDevice);
      owner?.signal.throwIfAborted();
      this.setStatus('listening', '听你说');

      let wav;
      let duration;
      const pending = this.pendingAudio || null;
      this.pendingAudio = null;
      try {
        if (pending) {
          // 播放时被打断录下来的那半句，直接用。
          wav = pending.wav;
          duration = pending.seconds;
        } else if (untilSilence === true || (untilSilence !== false && seconds === undefined)) {
          // 说完就停：一直听到静下来。
          const listenAbort = new AbortController();
          this._listenAbort = listenAbort;
          const recorded = await recordUntilSilence(this.cfg.ffmpegPath, {
            device,
            maxSeconds: clamp(asNumber(seconds, 15), 3, this.cfg.maxRecordSeconds),
            silenceMs: clamp(asNumber(silenceMs, 1200), 200, 3000),
            minSpeechMs: owner ? 150 : 300,
            signal: listenAbort.signal,
          });
          this._listenAbort = null;
          if (recorded.reason === 'error') throw new Error('录音失败，请检查麦克风。');
          if (recorded.reason === 'aborted') {
            this.setStatus('idle');
            return {
              ok: true,
              text: '',
              wav: '',
              seconds: recorded.durationSeconds,
              elapsedSeconds: 0,
              device,
              reason: 'aborted',
              hint: '挂了。',
            };
          }
          if (!recorded.speech) {
            this.setStatus('idle');
            return {
              ok: true,
              text: '',
              wav: '',
              seconds: recorded.durationSeconds,
              elapsedSeconds: 0,
              device,
              reason: recorded.reason,
              hint: '没听到人开口。',
            };
          }
          wav = join(this.cfg.workDir, `listen-${timestamp()}.wav`);

          writeFileSync(wav, pcmToWav(recorded.pcm, { sampleRate: recorded.sampleRate, channels: 1 }));
          duration = recorded.durationSeconds;
        } else {
          const secondsWanted = clamp(
            asNumber(seconds, this.cfg.recordSeconds),
            1,
            this.cfg.maxRecordSeconds,
          );
          wav = join(this.cfg.workDir, `listen-${timestamp()}.wav`);
          const recorded = await recordMicrophone(this.cfg.ffmpegPath, {
            device,
            seconds: secondsWanted,
            out: wav,
          });
          duration = recorded.durationSeconds;
        }
        this.setStatus('thinking', '转写');
      } finally {
        if (this.status.state === 'listening') this.setStatus('idle');
      }

      let result;
      try {
        const lang = asString(language) || this.cfg.language;
        result =
          this.cfg.asrProvider === 'cloud'
            ? await this.cloudAsr.transcribe(wav, { language: lang })
            : await this.asr.transcribe({ wav, language: lang });
      } finally {
        this.setStatus('idle');
      }

      owner?.signal.throwIfAborted();
      const voice = this.cfg.recognizeVoices || this.cfg.recognizeEmotion ? await this.#recognize(wav, result.text) : null;

      return {
        ok: true,
        text: result.text,
        voice,
        wav,
        seconds: Math.round(duration * 100) / 100,
        elapsedSeconds: result.elapsedSeconds,
        device,
        reason: 'heard',
        hint: result.text ? '' : '没有检测到清楚的语音，靠近一点或者大声点。',
      };
    }, owner);
  }

  /**
   * 找一个能用的 PowerShell。
   *
   * 商店版的 pwsh 是执行别名，Node 的 existsSync 看不见它，只能真起一次；
   * pwsh 7 比 5.1 多认两个中文 SAPI 音色（瑶瑶、康康），所以值得优先。
   */
  async ps() {
    if (this._ps) return this._ps;
    const candidates = [];
    const explicit = asString(this.cfg.powershellPath);
    if (explicit) candidates.push(explicit);
    for (const dir of (process.env.PATH || '').split(';').map((part) => part.trim()).filter(Boolean)) {
      candidates.push(join(dir, 'pwsh.exe'));
    }
    candidates.push(join(homedir(), 'AppData', 'Local', 'Microsoft', 'WindowsApps', 'pwsh.exe'));
    candidates.push('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
    candidates.push('powershell.exe');

    for (const candidate of [...new Set(candidates)]) {
      const result = await run(candidate, ['-NoProfile', '-Command', 'exit 0'], {
        timeoutMs: 8_000,
      }).catch(() => null);
      if (result && result.code === 0) {
        this._ps = candidate;
        return candidate;
      }
    }
    this._ps = 'powershell.exe';
    return this._ps;
  }

  /** 本机装的中文 SAPI 音色，一分钟缓存一次就够了。 */
  async systemVoices() {
    if (this.voiceCache && Date.now() - this.voiceCache.at < 60_000) {
      return this.voiceCache.value;
    }
    const all = await listSystemVoices(await this.ps()).catch(() => []);
    const zh = all.filter((voice) => /Chinese|Huihui|Yaoyao|Kangkang/i.test(voice));
    this.voiceCache = { at: Date.now(), value: zh };
    return zh;
  }

  /** 面板里可选的全部音色。 */
  async voices() {
    const clones = listClones(this.settingsFile).map((clone) => ({
      id: `clone:${clone.id}`,
      label: clone.name,
      cloned: true,
    }));
    return {
      breeze: [
        ...BREEZE_VOICES.map((voice) => ({ id: voice.id, label: voice.label, style: voice.style })),
        ...clones,
        { id: 'custom', label: '自定义语气', style: this.cfg.ttsStyle },
      ],
      sovits: [
        { id: 'feiyu', label: `默认（feiyu ${this.cfg.cosyStyle}）` },
        ...clones,
      ],
      cloud: this.cfg.cloudVoices.map((name) => ({ id: name, label: `云端 ${name}` })),
      system: await this.systemVoices(),
      clones: listClones(this.settingsFile).map((clone) => ({
        id: clone.id,
        name: clone.name,
        text: clone.text,
        createdAt: clone.createdAt,
      })),
    };
  }

  /** 录一段参考音，存到 inbox，等用户确认文字稿后再 addCloneVoice。 */
  async recordReference({ seconds = 20 } = {}) {
    return this.serial(async () => {
      const wanted = clamp(asNumber(seconds, 20), 5, 60);
      const device = await this.pickDevice('');
      const dir = inboxDir(this.settingsFile);
      mkdirSync(dir, { recursive: true });
      const wav = join(dir, `ref-${timestamp()}.wav`);
      const recorded = await recordMicrophone(this.cfg.ffmpegPath, {
        device,
        seconds: wanted,
        out: wav,
      });
      return { wav, seconds: Math.round(recorded.durationSeconds * 100) / 100 };
    });
  }

  addCloneVoice({ name, text, wavPath }) {
    const result = addClone(this.settingsFile, { name, text, wavPath });
    return { id: result.id, name: result.name };
  }

  /** 连续对话的停止开关：面板点「停」时置上，循环下一轮看到就收。 */
  requestVoiceStop() {
    this.testAbort?.abort();
    if (!this.call) return;
    this.call.abort();
    if (this._status.detail === '转写') this.asr.stop();
    // 正在录音的话，立刻掐掉，别让他等满一拍。
    this._listenAbort?.abort();
  }

  removeCloneVoice(id) {
    return removeClone(this.settingsFile, String(id || ''));
  }

  /**
   * 说一段话。
   *
   * stream=true 时按标点切句：第一句合成完就开始放，后面的句子边放边合成。
   * bargeIn=true 时，播放期间一直听着麦克风，有人开口就立刻停下。
   */
  async speak({
    text,
    engine,
    voiceId,
    style,
    play = true,
    stream = true,
    bargeIn = false,
  } = {}) {
    return this.serial(async () => {
      const speakText = asString(text);
      if (speakText === '') throw new Error('text 是必填的：要念什么？');
      const chosen = await this.#resolveChosen({ engine, voiceId, style });

      const started = Date.now();
      const clauses = stream ? splitClauses(speakText) : [speakText];
      const files = [];
      let totalSeconds = 0;
      let interrupted = false;

      const player = play ? new Player(await this.ps()) : null;
      const device = play ? await this.pickDevice('') : '';

      let nextPiece = this.#synthPiece(clauses[0], chosen, 0);
      try {
        for (let index = 0; index < clauses.length; index += 1) {
          const piece = await nextPiece;
          files.push(piece.wav);
          totalSeconds += piece.seconds;
          if (index + 1 < clauses.length) {
            nextPiece = this.#synthPiece(clauses[index + 1], chosen, index + 1);
          }
          if (!player) continue;

          const abort = new AbortController();
          const watcher = bargeIn ? this.#watchForBargeIn(abort, device) : null;
          this.setStatus('speaking');
          try {
            await player.play(piece.wav, {
              signal: abort.signal,
              timeoutMs: this.cfg.playTimeoutMs,
            });
          } catch (error) {
            if (error.code === 'ABORTED') {
              interrupted = true;
              break;
            }
            throw error;
          } finally {
            await watcher?.cancel();
          }
        }
      } finally {
        player?.stop();
        this.setStatus('idle');
      }

      return {
        ok: true,
        wav: files[0] ?? '',
        files,
        engine: chosen.engine,
        voice: chosen.voice,
        style: chosen.style,
        seconds: Math.round(totalSeconds * 100) / 100,
        clauses: clauses.length,
        interrupted,
        elapsedSeconds: Math.round(((Date.now() - started) / 1000) * 10) / 10,
      };
    });
  }

  /**
   * 边出字边念的嘴：留着播放器和音色，来一句念一句。
   *
   * 说话期间一直听着麦克风（bargeIn），你一开口就停，并标记 interrupted。
   * 每句串行：合成完再放，放的时候同时合成下一句。
   *
   * @param {{engine?: string, voiceId?: string, style?: string, bargeIn?: boolean}} options
   */
  async openStreamSpeaker(options = {}) {
    const self = this;
    const chosen = await this.#resolveChosen({
      engine: options.engine,
      voiceId: options.voiceId,
      style: options.style,
    });
    // 语气影响语速：他急了/难过了，念得缓一点；高兴就快一点。
    const speedScale = Number.isFinite(options.speedScale) ? options.speedScale : 1;
    chosen.speed = clamp(asNumber(this.cfg.cosySpeed, 1) * speedScale, 0.5, 2);

    const ps = await this.ps();
    const player = new Player(ps);
    const device = await this.pickDevice('');
    const bargeIn = options.bargeIn !== false;
    const shouldPlay = options.play !== false;

    let chain = Promise.resolve();
    let stopped = false;
    let interrupted = false;
    let spokenSeconds = 0;
    let index = 0;
    let failure = null;
    let bargeCapture = null;
    const bargeAbort = new AbortController();
    const files = [];

    const ensureCapture = () => {
      if (!bargeIn || !shouldPlay || bargeCapture) return;
      const captureAbort = new AbortController();
      bargeCapture = {
        abort: captureAbort,
        startedAt: Date.now(),
        promise: recordBargeIn(self.cfg.ffmpegPath, {
          device,
          signal: captureAbort.signal,
          onSpeech: () => bargeAbort.abort(),
        })
          .then((result) => {
            if (!captureAbort.signal.aborted && result.speech && result.pcm.length > 3200) {
              const wav = join(self.cfg.workDir, `barge-${timestamp()}.wav`);
              writeFileSync(wav, pcmToWav(result.pcm, { sampleRate: result.sampleRate, channels: 1 }));
              self.pendingAudio = { wav, seconds: result.durationSeconds };
            }
            return result;
          })
          .catch(() => null),
      };
    };

    const say = (text) => {
      const piece = asString(text);
      if (!piece || stopped) return;
      chain = chain.then(async () => {
        if (stopped) return;
        const started = Date.now();
        let file;
        try {
          file = await this.#synthPiece(piece, chosen, index);
        } catch (error) {
          failure = failure ?? error;
          stopped = true;
          throw error;
        }
        index += 1;
        if (stopped) return;
        files.push(file.wav);
        spokenSeconds += file.seconds;
        if (!shouldPlay) return;
        this.setStatus('speaking');

        ensureCapture();
        const abort = new AbortController();
        const signal = AbortSignal.any([abort.signal, bargeAbort.signal]);
        try {
          await player.play(file.wav, {
            signal,
            timeoutMs: this.cfg.playTimeoutMs,
          });
        } catch (error) {
          if (error.code === 'ABORTED') {
            interrupted = true;
            stopped = true;
          } else {
            throw error;
          }
        }
        void started;
      }).catch(error => { failure ??= error; stopped = true; });
    };

    return {
      get interrupted() {
        return interrupted;
      },
      get spokenSeconds() {
        return Math.round(spokenSeconds * 100) / 100;
      },
      get files() {
        return files.slice();
      },
      say,
      async end() {
        await chain.catch(() => {});
        player.stop();
        if (bargeCapture) {
          if (!interrupted) bargeCapture.abort.abort();
          const timer = setTimeout(() => bargeCapture?.abort.abort(), 8000);
          await bargeCapture.promise;
          clearTimeout(timer);
          bargeCapture = null;
        }
        self.setStatus('idle');
        if (failure) throw failure;
        return {
          interrupted,
          seconds: Math.round(spokenSeconds * 100) / 100,
          files: files.slice(),
          voice: chosen.voice,
          engine: chosen.engine,
        };
      },
      stop() {
        stopped = true;
        bargeAbort.abort();
        bargeCapture?.abort.abort();
        player.stop();
      },
    };
  }

  /** 定下这一句用哪个引擎、哪个音色、哪段参考音。 */
  async #resolveChosen({ engine, voiceId, style }) {
    const engineName = asString(engine) || this.cfg.ttsEngine;
    const requestedVoice = asString(voiceId);
    const cloneId = requestedVoice.startsWith('clone:') ? requestedVoice.slice('clone:'.length) : '';
    const clone = cloneId
      ? listClones(this.settingsFile).find((item) => item.id === cloneId)
      : null;
    if (cloneId && !clone) throw new Error('这个克隆音色不在了，刷新一下面板。');

    if (engineName === 'sovits') {
      return {
        engine: 'sovits',
        voice: clone?.name || 'feiyu',
        clone,
        style: asString(style) || undefined,
      };
    }
    if (engineName === 'cloud') {
      return { engine: 'cloud', voice: requestedVoice || this.cfg.cloudVoice };
    }
    if (clone) {
      return { engine: 'breeze', voice: clone.name, clone, style: asString(style) || undefined };
    }
    return resolveVoice({
      engine: engineName,
      voiceId: requestedVoice,
      style: asString(style),
      systemVoices: await this.systemVoices(),
      fallbackSystemVoice: this.cfg.sapiVoice,
      fallbackStyle: this.cfg.ttsStyle,
    });
  }

  /** 合成一句，落成 wav。 */
  async #synthPiece(text, chosen, index) {
    const wav = join(this.cfg.workDir, `speak-${timestamp()}-${index}.wav`);
    if (chosen.engine === 'system') {
      await synthesizeSystem({
        powershell: await this.ps(),
        text,
        out: wav,
        voice: chosen.voice || this.cfg.sapiVoice,
      });
      return { wav, seconds: wavDuration(readFileSync(wav)) };
    }

    if (chosen.engine === 'sovits') {
      const { wav: bytes } = await this.cosy.synthesize(text, {
        refAudio: chosen.clone?.wav,
        refText: chosen.clone?.text,
        speed: chosen.speed,
      });
      writeFileSync(wav, bytes);
      return { wav, seconds: wavDuration(readFileSync(wav)) };
    }

    if (chosen.engine === 'cloud') {
      const { wav: bytes } = await this.cloud.synthesize(text, {
        voice: chosen.voice,
        speed: chosen.speed,
      });
      writeFileSync(wav, bytes);
      return { wav, seconds: wavDuration(readFileSync(wav)) };
    }

    const synthesized = chosen.clone
      ? await this.tts.synthesizeClone(text, {
          audioPath: chosen.clone.wav,
          refText: chosen.clone.text,
          style: chosen.style,
        })
      : await this.tts.synthesize(text, chosen.style);
    const { pcm, sampleRate } = synthesized;

    writeFileSync(wav, pcmToWav(pcm, { sampleRate, channels: 1 }));
    return { wav, seconds: Math.round((pcm.length / (sampleRate * 2)) * 100) / 100 };
  }

  /** 播放期间听着；有人开口就把播放掐了。 */
  #watchForBargeIn(abort, device) {
    let cancelled = false;
    const monitor = new AbortController();
    const done = (async () => {
      while (!cancelled && !abort.signal.aborted) {
        const result = await waitForSpeech(this.cfg.ffmpegPath, {
          device,
          maxMs: 5_000,
          level: 2_600,
          signal: monitor.signal,
        }).catch(() => ({ spoken: false }));
        if (cancelled || abort.signal.aborted) return;
        if (result.spoken) {
          abort.abort();
          return;
        }
      }
    })();
    return {
      cancel() {
        cancelled = true;
        monitor.abort();
        return done;
      },
    };
  }

  async health() {
    return this.serial(async () => {
      const checks = [];
      const ffmpeg = await run(this.cfg.ffmpegPath, ['-version'], { timeoutMs: 15_000 }).catch(
        (error) => ({ code: -1, stderr: String(error.message) }),
      );
      checks.push({ name: 'FFmpeg', ok: ffmpeg.code === 0, detail: this.cfg.ffmpegPath });

      const whisper = await run(
        this.cfg.asrPython,
        ['-c', 'import faster_whisper,sys;print(faster_whisper.__version__)'],
        { timeoutMs: 60_000 },
      ).catch((error) => ({ code: -1, stderr: String(error.message) }));
      checks.push({
        name: 'faster-whisper（Python）',
        ok: whisper.code === 0,
        detail:
          whisper.code === 0
            ? `${this.cfg.asrPython} · ${whisper.stdout.trim()}`
            : `${this.cfg.asrPython} · ${String(whisper.stderr).slice(-200)}`,
      });

      const devices = await this.devices().catch(() => ({ devices: [], default: null }));
      checks.push({
        name: '麦克风',
        ok: devices.devices.length > 0,
        detail:
          devices.devices.length > 0
            ? `${devices.devices.length} 个，默认「${devices.default}」`
            : '一个都没找到',
      });

      const ps = await this.ps();
      const playable = await checkPlayback(ps);
      checks.push({
        name: '播放器（Windows SoundPlayer）',
        ok: playable,
        detail: 'PowerShell PlaySync',
      });

      let breezeOk = false;
      try {
        const response = await fetch(`http://127.0.0.1:${this.cfg.ttsPort}/v1/model`, {
          signal: AbortSignal.timeout(2_000),
        });
        breezeOk = response.ok;
      } catch {
        breezeOk = false;
      }
      const breezeInstalled = existsSync(this.cfg.ttsPython) && existsSync(this.cfg.ttsModel);
      checks.push({
        name: 'Breeze 语音服务（按需）',
        ok: breezeOk || breezeInstalled,
        detail: breezeOk
          ? `已在 127.0.0.1:${this.cfg.ttsPort} 运行`
          : breezeInstalled
            ? '没在跑；第一次说话会自动拉起（要等模型加载）'
            : `找不到 Breeze：${this.cfg.ttsModel}`,
      });

      let cosyOk = false;
      try {
        const response = await fetch(`http://127.0.0.1:${this.cfg.cosyPort}/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        cosyOk = response.ok;
      } catch {
        cosyOk = false;
      }
      const cosyInstalled =
        existsSync(this.cfg.cosyPython) &&
        existsSync(`${this.cfg.cosyDir}\\feiyu_server.py`);
      checks.push({
        name: 'CosyVoice 快嘴（按需）',
        ok: cosyOk || cosyInstalled,
        detail: cosyOk
          ? `已在 127.0.0.1:${this.cfg.cosyPort} 运行`
          : cosyInstalled
            ? '没在跑；第一次说话会自动拉起'
            : '找不到 CosyVoice 目录或 Python',
      });

      if (this.cfg.cloudKey || this.cfg.cloudAsrKey) {
        checks.push({
          name: '云端（OpenAI 兼容）',
          ok: true,
          detail: [
            this.cfg.cloudKey ? `嘴→${this.cfg.cloudModel}` : '嘴没配',
            this.cfg.cloudAsrKey ? `耳→${this.cfg.cloudAsrModel}` : '耳没配',
          ].join('，'),
        });
      }

      const voices = await listSystemVoices(ps).catch(() => []);
      const zhVoices = voices.filter((voice) => /Chinese|Huihui|Yaoyao|Kangkang/i.test(voice));
      checks.push({
        name: 'Windows 备用音色',
        ok: zhVoices.length > 0,
        detail: zhVoices.join('、') || '没有中文音色',
      });

      return { ok: checks.every((check) => check.ok), checks };
    });
  }

  /** 录一段当声纹底，默认 8 秒。 */
  async enrollFromMic({ name, seconds } = {}) {
    return this.serial(async () => {
      const device = await this.pickDevice('');
      const wanted = clamp(asNumber(seconds, this.cfg.enrollSeconds), 3, 20);
      const wav = join(this.cfg.workDir, `enroll-${timestamp()}.wav`);
      await recordMicrophone(this.cfg.ffmpegPath, { device, seconds: wanted, out: wav });
      this.setStatus('thinking', '存声纹');
      try {
        const embedding = await this.speaker.embed(wav);
        const added = addSpeaker(this.settingsFile, { name, embedding });
        return { ...added, wav, seconds: wanted };
      } finally {
        this.setStatus('idle');
      }
    });
  }

  /** 从一段已有 wav 存声纹（比如克隆音色的参考音）。 */
  async enrollFromWav({ name, wavPath }) {
    if (!wavPath || !existsSync(wavPath)) throw new Error('找不到那段音频。');
    const embedding = await this.speaker.embed(wavPath);
    return addSpeaker(this.settingsFile, { name, embedding });
  }

  speakers() {
    return listSpeakers(this.settingsFile);
  }

  /** 面板小窗：最近认过的人（不含向量本身）。 */
  recentRecognitions() {
    return this.recognitions.map((entry) => ({
      time: entry.time,
      text: entry.text,
      best: entry.best,
      second: entry.second,
      ambiguous: entry.ambiguous,
      none: entry.none,
      emotion: entry.emotion,
      scored: Boolean(entry.embedding),
    }));
  }

  /** 把最近这一句的声纹补进某个人（疑问回答之后）。 */
  reinforceLast(id, index = 0) {
    const entry = this.recognitions[index];
    if (!entry?.embedding) throw new Error('这句还没算出声纹。');
    return reinforceSpeaker(this.settingsFile, id, entry.embedding);
  }

  async reinforceFromWav({ id, wavPath }) {
    if (!wavPath || !existsSync(wavPath)) throw new Error('找不到那段音频。');
    const embedding = await this.speaker.embed(wavPath);
    return reinforceSpeaker(this.settingsFile, id, embedding);
  }

  /** 调试：拿一段 wav 试试认成谁。 */
  async testVoice(wavPath) {
    if (!wavPath || !existsSync(wavPath)) throw new Error('找不到那段音频。');
    const embedding = await this.speaker.embed(wavPath);
    return matchSpeaker(this.settingsFile, embedding, {
      accept: this.cfg.speakerAccept,
      margin: this.cfg.speakerMargin,
    });
  }

  removeSpeakerVoice(id) {
    return removeSpeaker(this.settingsFile, id);
  }

  async #recognize(wav, text) {
    const result = { best: null, second: null, ambiguous: false, none: true };
    try {
      this.setStatus('thinking', '认人');
      let embedding = null;
      if (this.cfg.recognizeVoices) {
        embedding = await this.speaker.embed(wav);
        const matched = matchSpeaker(this.settingsFile, embedding, {
          accept: this.cfg.speakerAccept,
          margin: this.cfg.speakerMargin,
        });
        result.best = matched.best;
        result.second = matched.second;
        result.ambiguous = matched.ambiguous;
        result.none = matched.none;
      }

      if (this.cfg.recognizeEmotion) {
        const emotion = await this.emotion.analyze(wav).catch((error) => ({
          error: String(error?.message ?? error),
        }));
        result.emotion = emotion;
      }

      this.recognitions.unshift({
        time: Date.now(),
        wav,
        text: String(text || '').slice(0, 120),
        ...result,
        embedding,
      });
      if (this.recognitions.length > 20) this.recognitions.pop();
      return result;
    } catch (error) {
      return { ...result, error: String(error?.message ?? error) };
    } finally {
      this.setStatus('idle');
    }
  }

  stop() {
    this.closed = true;
    this.pauseWake();
    this.requestVoiceStop();
    this._listenAbort?.abort();
    this.asr.stop();
    this.tts.stop();
    this.cosy.stop();
    this.speaker.stop();
    this.emotion.stop();
  }
}
