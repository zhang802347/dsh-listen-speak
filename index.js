/**
 * dsh-listen-speak —— 「听与说」。
 *
 * 给 agent 装一只耳朵和一张嘴：
 *   ear_devices  看看这台机器有几个麦克风
 *   ear_listen   录一段，交给 faster-whisper 转成文字
 *   mouth_speak  把一句话合成语音，从音箱放出来
 *   ear_health   自检：FFmpeg / Python / 模型 / 语音服务
 *
 * 设置面板（client.js）挂在「设置 → 插件 → 听与说」的页面里，通过下面的
 * 本机路由读写同一套能力；面板改的值落到 ~/.dsh-listen-speak/settings.json。
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ListeningEngine } from './lib/engine.js';
import { hangup, matchWake } from './lib/wake.js';
import { toneSpeed, withToneHint } from './lib/tone.js';

export const name = 'listen-speak';
export const inject = ['tools'];

const text = (value) => [{ type: 'text', text: String(value) }];
const asNumber = (value, fallback) => {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : fallback;
};
const asString = (value) => (typeof value === 'string' ? value.trim() : '');
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * 把引擎返回的东西收成“能原样变成 JSON”的纯数据。
 *
 * 引擎里到处是 `style: asString(x) || undefined`，只要有一个字段是 undefined，
 * 序列化就走样，工具那边会报 "value is not lossless JSON"——半夜就是这么哑掉的。
 */
function plain(value) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value;
  }
  if (Array.isArray(value)) return value.map(plain);
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (typeof item === 'function') continue;
    out[key] = plain(item);
  }
  return out;
}

/** 本机路由只给回环地址用：这些接口能开麦、能放声音。 */
function isLoopback(socket) {
  const address = socket?.remoteAddress ?? '';
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address === ''
  );
}

/** 通话日志：为什么挂的，事后能查。 */
function logVoice(settingsFile, event, extra = {}) {
  try {
    appendFileSync(
      join(dirname(settingsFile), 'voice.log'),
      `${JSON.stringify({ t: new Date().toISOString(), event, ...extra })}\n`,
      'utf8',
    );
  } catch {
    /* 日志写不进去不该影响通话 */
  }
}

/**
 * 一轮语音问答：把话发进会话，跟着助手流边出字边念，直到这一轮收口。
 * @returns {{reply: string, interrupted: boolean, seconds: number, voice: string}}
 */
async function streamVoiceTurn({ controller, engine, sessionId, text, options, signal }) {
  const tone = engine.config.toneAdapt !== false ? options.tone || null : null;
  const speaker = await engine.openStreamSpeaker({
    engine: asString(options.engine) || undefined,
    voiceId: asString(options.voiceId) || undefined,
    bargeIn: options.bargeIn !== false,
    play: options.play !== false,
    speedScale: toneSpeed(tone),
  });
  const promptText = withToneHint(text, tone);

  const abort = new AbortController();
  const cancel = () => { abort.abort(); speaker.stop(); };
  signal.addEventListener('abort', cancel, { once: true });
  const watchdog = setTimeout(() => abort.abort(), 300_000);
  let reply = '';
  let buffer = '';
  let pending, tick;

  try {
    signal.throwIfAborted();
    const iterator = controller.follow(
      {
        address: { kind: 'session', sessionId },
        assistantStream: true,
        activate: true,
        maxMessages: 4,
      },
      abort.signal,
    )[Symbol.asyncIterator]();

    await controller.prompt(
      {
        requestId: `voice-${Date.now().toString(36)}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
        clientTimeZone: 'Asia/Shanghai',
      },
      AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]),
    );
    engine.setStatus('thinking', '等回答');

    // follow 是长连接，一轮结束它也不会自己断；靠「助手消息落定」和
    // 「会话不再 running」两条判断收工，后面那条每 2 秒看一次。
    const startedLoop = Date.now();
    pending = iterator.next();
    while (!abort.signal.aborted) {
      const raced = await Promise.race([
        pending.then((value) => ({ kind: 'frame', value })),
        new Promise((resolve) => { tick = setTimeout(() => resolve({ kind: 'tick' }), 2_000); }),
      ]);
      clearTimeout(tick);
      if (abort.signal.aborted) break;

      if (raced.kind === 'tick') {
        const state = await controller
          .state({ sessionId }, AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]))
          .catch(() => ({ running: false }));
        const quiet = reply.trim() !== '' || Date.now() - startedLoop > 12_000;
        if (!state.running && quiet) break;
        continue;
      }

      const { value: frame, done } = raced.value;
      if (done) break;
      if (abort.signal.aborted) break;
      if (frame?.type === 'assistant-stream' && frame.frame?.type === 'chunk') {
        const chunk = frame.frame.chunk || {};
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) {
          reply += chunk.text;
          buffer += chunk.text;
          const split = takeSentences(buffer);
          buffer = split.rest;
          for (const sentence of split.sentences) speaker.say(sentence);
        }
      }
      if (speaker.interrupted) break;
      if (frame?.type === 'assistant-stream' && frame.frame?.type === 'end' && reply.trim() !== '') {
        break;
      }
      pending = iterator.next();
    }
  } catch (error) {
    if (!abort.signal.aborted || signal.aborted) {
      speaker.stop();
      await speaker.end().catch(() => {});
      signal.removeEventListener('abort', cancel);
      throw error;
    }
  } finally {
    pending?.catch?.(() => {});
    abort.abort();
    clearTimeout(tick);
    clearTimeout(watchdog);
  }

  if (buffer.trim()) speaker.say(buffer);
  const spoken = await speaker.end().finally(() => signal.removeEventListener('abort', cancel));
  return {
    reply: reply.trim() || buffer.trim(),
    interrupted: spoken.interrupted,
    seconds: spoken.seconds,
    voice: spoken.voice,
  };
}

async function readJson(req, limit = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('请求体太大了。');
    chunks.push(chunk);
  }
  if (total === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** 挑最近动过的那个会话。 */
async function pickSession(controller) {
  const list = await controller.list({}, AbortSignal.timeout(10_000));
  const items = Array.isArray(list.items) ? [...list.items] : [];
  items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return items[0]?.sessionId ?? '';
}

/** 从会话记录里抠出最后一条助手说的话。 */
function extractAssistantText(records) {
  let found = '';
  for (const record of records) {
    const event = record?.event;
    if (!event || typeof event.type !== 'string') continue;
    if (!event.type.startsWith('assistant')) continue;
    const text = collectText(event.data);
    if (text) found = text;
  }
  return found.trim();
}

/** 从还没念的缓冲里切出完整的句子；没标点但太长的也先切一段。 */
function takeSentences(buffer) {
  const sentences = [];
  let rest = buffer;
  for (;;) {
    const match = rest.match(/^[^。！？!?；;\n]+[。！？!?；;\n]/);
    if (!match) break;
    sentences.push(match[0].trim());
    rest = rest.slice(match[0].length);
  }
  if (rest.length > 80) {
    const comma = rest.lastIndexOf('，', 80);
    const cut = comma > 30 ? comma + 1 : 80;
    sentences.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  return { sentences, rest };
}

function collectText(value, depth = 0) {  if (!value || depth > 4) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => collectText(item, depth + 1)).join('');
  if (typeof value !== 'object') return '';
  if (typeof value.text === 'string' && (value.type === 'text' || value.type === undefined)) {
    return value.text;
  }
  if (Array.isArray(value.content)) return collectText(value.content, depth + 1);
  if (Array.isArray(value.blocks)) return collectText(value.blocks, depth + 1);
  if (value.message) return collectText(value.message, depth + 1);
  return '';
}

export function apply(ctx, config) {
  const engine = new ListeningEngine(config);
  const cfg = engine.config;

  const earDevices = {
    name: 'ear_devices',
    description: '列出这台机器上的麦克风（DirectShow 录音设备），并标出默认会用的那个。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object',
        properties: {
          devices: { type: 'array', items: { type: 'string' } },
          default: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const devices = Array.isArray(value?.devices) ? value.devices : [];
        if (devices.length === 0) return text('没找到录音设备。');
        return text(`麦克风 ${devices.length} 个：${devices.join('；')}。默认用「${value.default}」。`);
      },
    },
    isConcurrencySafe: () => false,
    execute: () => engine.devices(),
    timeoutMs: 60_000,
  };

  const earListen = {
    name: 'ear_listen',
    description:
      '用麦克风听一段话，转成文字。默认「说完就停」：一直听，直到你停下来 1.2 秒，最长 15 秒。也可以指定 seconds 录固定时长。',
    parameters: {
      type: 'object',
      properties: {
        seconds: {
          type: 'number',
          description: `固定录多久，1–${cfg.maxRecordSeconds} 秒。省略就听完为止（上限 15 秒）。`,
        },
        untilSilence: {
          type: 'boolean',
          description: '是否说完就停，默认 true；设 false 且给 seconds 时按固定时长录。',
        },
        device: {
          type: 'string',
          description: '麦克风名字，省略就用默认的那只（可用 ear_devices 查看）。',
        },
        language: { type: 'string', description: `语言代码，默认 ${cfg.language}。` },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
          wav: { type: 'string' },
          seconds: { type: 'number' },
          elapsedSeconds: { type: 'number' },
          device: { type: 'string' },
          voice: { type: 'object' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value?.ok) return text(`没听见：${value?.hint ?? '未知原因'}`);
        if (!value.text) return text('录到了，但没听出人话。');
        const who = value.voice?.best?.name && !value.voice.none ? `（${value.voice.best.name}）` : '';
        return text(`听见${who}：${value.text}`);
      },
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs) {
      const args = rawArgs ?? {};
      const value = await engine.listen({
        seconds: args.seconds === undefined ? undefined : asNumber(args.seconds, cfg.recordSeconds),
        untilSilence: args.untilSilence,
        device: asString(args.device),
        language: asString(args.language),
      });
      return plain(value);
    },
    timeoutMs: cfg.asrTimeoutMs + 90_000,
  };

  const earChat = {
    name: 'ear_chat',
    description:
      '对话用的一听：等你开口，说完就断（默认静下来 0.6 秒），把这一句转成字交回来。比 ear_listen 断得干脆、等的上限长（默认 20 秒），适合一轮一轮地聊——你回完话，再调它听下一句。',
    parameters: {
      type: 'object',
      properties: {
        seconds: {
          type: 'number',
          description: '最多等多久（秒），默认 20。到这个时间还没人开口就空手回来。',
        },
        silenceMs: {
          type: 'number',
          description: '静多久算说完，默认 600 毫秒；说得慢的人可以调到 900。',
        },
        device: {
          type: 'string',
          description: '麦克风名字，省略用默认那只。',
        },
        language: { type: 'string', description: `语言代码，默认 ${cfg.language}。` },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
          seconds: { type: 'number' },
          device: { type: 'string' },
          voice: { type: 'object' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (!value?.ok) return text(`没听见：${value?.hint ?? '未知原因'}`);
        if (!value.text) return text('这轮没听到人说话。');
        const who = value.voice?.best?.name && !value.voice.none ? `（${value.voice.best.name}）` : '';
        return text(`听见${who}：${value.text}`);
      },
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs) {
      const args = rawArgs ?? {};
      const value = await engine.listen({
        untilSilence: true,
        seconds: clamp(asNumber(args.seconds, 20), 3, cfg.maxRecordSeconds),
        silenceMs: clamp(asNumber(args.silenceMs, 600), 200, 3000),
        device: asString(args.device),
        language: asString(args.language),
      });
      return plain(value);
    },
    timeoutMs: cfg.asrTimeoutMs + 90_000,
  };

  const mouthSpeak = {
    name: 'mouth_speak',
    description:
      '把一段文字念出来，从音箱放。engine=sovits 用本机 CosyVoice（快）；engine=breeze 用 Breeze（自然、慢，吃显存）；engine=cloud 用云端 OpenAI 兼容接口（要 Key，最快）；engine=system 用 Windows 自带音色（机器音）。默认按句切、先合成先放，等整句念完才返回。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要念的内容（必填）。' },
        style: {
          type: 'string',
          description: '想怎么念，一句话描述；省略就用配置里的默认语气。',
        },
        engine: {
          type: 'string',
          enum: ['sovits', 'breeze', 'cloud', 'system'],
          description: `用哪个引擎，默认 ${cfg.ttsEngine}。`,
        },
        voiceId: {
          type: 'string',
          description:
            '音色。sovits：feiyu 或 clone:<id>；breeze：gentle/bright/low/news/lively；cloud：alloy/echo/fable/onyx/nova/shimmer；system：本机中文音色名。',
        },
        play: {
          type: 'boolean',
          description: '是否真的从音箱放出来，默认 true；false 只生成音频文件。',
        },
        stream: {
          type: 'boolean',
          description: '按标点切句、第一句先合成先放，默认 true。',
        },
        bargeIn: {
          type: 'boolean',
          description: '播放时听着麦克风，你开口就停下，默认 false。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          wav: { type: 'string' },
          engine: { type: 'string' },
          seconds: { type: 'number' },
          elapsedSeconds: { type: 'number' },
        },
      },
      render: (_args, value) =>
        text(
          `说完了（${value.engine}，${value.seconds} 秒音频${value.clauses > 1 ? `，${value.clauses} 句` : ''}${value.interrupted ? '，被你打断' : ''}）：${value.wav}`,
        ),
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs) {
      const args = rawArgs ?? {};
      const value = await engine.speak({
        text: args.text,
        engine: args.engine,
        voiceId: args.voiceId,
        style: args.style,
        play: args.play,
        stream: args.stream,
        bargeIn: args.bargeIn,
      });
      return plain(value);
    },
    timeoutMs: cfg.ttsTimeoutMs + cfg.ttsStartTimeoutMs + 60_000,
  };

  const earHealth = {
    name: 'ear_health',
    description: '自检「听与说」：FFmpeg、Python、Whisper 模型、麦克风、语音合成服务是否就绪。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          checks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                ok: { type: 'boolean' },
                detail: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const checks = Array.isArray(value?.checks) ? value.checks : [];
        const lines = checks.map(
          (check) =>
            `${check.ok ? '✅' : '❌'} ${check.name}${check.detail ? `：${check.detail}` : ''}`,
        );
        return text(lines.join('\n') || '没有检查项。');
      },
    },
    isConcurrencySafe: () => false,
    execute: () => engine.health(),
    timeoutMs: 120_000,
  };

  const disposers = [
    ctx.tools.register(earDevices),
    ctx.tools.register(earListen),
    ctx.tools.register(earChat),
    ctx.tools.register(mouthSpeak),
    ctx.tools.register(earHealth),
  ];

  const teardown = () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        /* 已经卸载 */
      }
    }
    engine.stop();
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => teardown, 'listen-speak.tools()');
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', teardown);
  }

  // 设置面板用的小路由。web profile 才有 webServer，没有就只留工具。
  ctx.inject?.(['webServer'], (scope) => {
    const send = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const guard = (req, res) => {
      if (req.method === 'POST' && (req.headers?.['sec-fetch-site'] === 'cross-site' ||
          !/^application\/json(?:;|$)/i.test(req.headers?.['content-type'] || ''))) {
        send(res, 403, { error: '只接受本机 JSON 请求。' });
        return false;
      }
      if (isLoopback(req.socket)) return true;
      send(res, 403, { error: '只接受本机请求。' });
      return false;
    };
    const fail = (res, error) => {
      send(res, 400, { error: String(error?.message ?? error) });
    };

    const converse = (body, automatic = false) => engine.withCall(automatic, async call => {
      const controller = ctx.get?.('sessionController');
      if (!controller) throw new Error('没有 sessionController，接不进会话。');

      const loop = body.loop === true;
      const provided = asString(body.text);
      const sessionId =
        asString(body.sessionId) || engine.config.voiceSessionId || (await pickSession(controller));
      if (!sessionId) throw new Error('找不到可以说话的会话。');

      call.signal.throwIfAborted();
      if (automatic) await engine.acknowledge(call.signal);
      const idleSeconds = asNumber(body.idleSeconds, loop ? 30 : undefined);
      const turns = [];
      let endedBy = '';
      for (let index = 0; ; index += 1) {
        if (index > 60) {
          endedBy = '轮次太多';
          break;
        }
        const heard =
          index === 0 && provided
            ? { text: provided, hint: '', reason: 'provided' }
            : await engine.listen({
                untilSilence: true,
                seconds: loop ? idleSeconds : body.seconds,
                device: asString(body.device),
                language: asString(body.language),
              }, call);
        if (call.signal.aborted) { endedBy = '你挂断了'; break; }
        if (loop && matchWake(heard.text, engine.config.wakeWords)) continue;

        logVoice(engine.settingsFile, 'listen', {
          turn: index + 1,
          reason: heard.reason || '',
          text: heard.text || '',
          seconds: heard.seconds,
        });

        if (!heard.text) {
          if (heard.reason === 'aborted') {
            endedBy = '你挂断了';
            break;
          }
          // 没听到话不算挂断：继续等下一个人开口，直到他挂或说停。
          if (automatic) { endedBy = '没听清，回到待机'; break; }
          turns.push({ spoken: false, reason: heard.hint || '没听清', retry: true });
          if (!loop) {
            endedBy = heard.reason === 'max' ? `${idleSeconds} 秒没人说话` : heard.hint || '没听见';
            break;
          }
          continue;
        }

        if (hangup(heard.text)) {
          endedBy = '你说停';
          turns.push({ spoken: false, reason: endedBy });
          break;
        }

        const result = await streamVoiceTurn({
          signal: call.signal,
          controller,
          engine,
          sessionId,
          text: heard.text,
          options: { ...body, tone: heard.voice?.emotion || null },
        });
        turns.push({ spoken: true, transcript: heard.text, ...result });
        logVoice(engine.settingsFile, 'answer', {
          turn: index + 1,
          reply: result.reply.slice(0, 200),
          interrupted: result.interrupted,
        });

        if (!loop) break;
        if (call.signal.aborted) {
          endedBy = '你挂断了';
          break;
        }
      }

      const last = turns[turns.length - 1] || {};
      logVoice(engine.settingsFile, 'hangup', { endedBy, turns: turns.length });
      return {
        spoken: turns.some((turn) => turn.spoken),
        turns,
        endedBy,
        ...last,
      };
    });

    const routes = [
      {
        name: 'listen-speak-wake-test', kind: 'exact', path: '/listen-speak/api/wake-test',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try { send(res, 200, await engine.testWake()); } catch (error) { fail(res, error); }
        },
      },
      {
        name: 'listen-speak-config',
        kind: 'exact',
        path: '/listen-speak/api/config',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method === 'GET') {
            try {
              const devices = await engine.devices().catch(() => ({ devices: [], default: '' }));
              const voices = await engine.voices();
              send(res, 200, {
                settings: engine.settingsSnapshot(),
                devices: devices.devices,
                defaultDevice: devices.default,
                voices,
              });
            } catch (error) {
              fail(res, error);
            }
            return;
          }
          if (req.method === 'POST') {
            try {
              const body = await readJson(req);
              const settings = engine.applySettings(body);
              send(res, 200, { settings });
            } catch (error) {
              fail(res, error);
            }
            return;
          }
          send(res, 405, { error: 'method not allowed' });
        },
      },
      {
        name: 'listen-speak-listen',
        kind: 'exact',
        path: '/listen-speak/api/listen',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const result = await engine.listen({
              seconds: body.seconds === undefined ? undefined : asNumber(body.seconds, undefined),
              untilSilence: body.untilSilence,
              device: asString(body.device),
              language: asString(body.language),
            });
            send(res, 200, result);
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-speak',
        kind: 'exact',
        path: '/listen-speak/api/speak',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const result = await engine.speak({
              text: body.text,
              engine: asString(body.engine),
              voiceId: asString(body.voiceId),
              style: asString(body.style),
              play: body.play !== false,
              stream: body.stream,
              bargeIn: body.bargeIn,
            });
            send(res, 200, result);
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-clone-record',
        kind: 'exact',
        path: '/listen-speak/api/clone/record',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            send(res, 200, await engine.recordReference({ seconds: asNumber(body.seconds, 20) }));
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-clone-add',
        kind: 'exact',
        path: '/listen-speak/api/clone',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            send(
              res,
              200,
              engine.addCloneVoice({
                name: body.name,
                text: body.text,
                wavPath: body.wavPath,
              }),
            );
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-clone-remove',
        kind: 'exact',
        path: '/listen-speak/api/clone/remove',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            send(res, 200, engine.removeCloneVoice(body.id));
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-stream-probe',
        kind: 'exact',
        path: '/listen-speak/api/stream-probe',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const controller = ctx.get?.('sessionController');
            if (!controller) return send(res, 500, { error: '没有 sessionController。' });
            const sessionId = asString(body.sessionId) || (await pickSession(controller));
            const text = asString(body.text) || '用三句话回答：第一句短一点，第二句长一点，第三句再来一句。';

            const state = await controller.state({ sessionId }, AbortSignal.timeout(10_000));
            const abort = new AbortController();
            const timer = setTimeout(() => abort.abort(), 90_000);

            const iterator = controller.follow(
              {
                address: { kind: 'session', sessionId },
                assistantStream: true,
                activate: true,
                maxMessages: 4,
              },
              abort.signal,
            );

            await controller.prompt(
              {
                requestId: `probe-${Date.now().toString(36)}`,
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text }],
                clientTimeZone: 'Asia/Shanghai',
              },
              AbortSignal.timeout(20_000),
            );

            const frames = [];
            for await (const frame of iterator) {
              if (frame?.type === 'assistant-stream') {
                const inner = frame.frame || {};
                const chunk = inner.chunk || {};
                frames.push({
                  kind: 'assistant-stream',
                  innerType: inner.type,
                  chunkType: chunk?.type,
                  keys: Object.keys(chunk || {}).slice(0, 8),
                  text: collectText(chunk).slice(0, 120),
                });
              } else if (frame?.type === 'event') {
                frames.push({ kind: 'event', type: frame.event?.type, preview: collectText(frame.event?.data).slice(0, 80) });
              } else {
                frames.push({ kind: frame?.type || 'unknown' });
              }
              if (frames.length >= 120 || abort.signal.aborted) break;
            }
            clearTimeout(timer);
            send(res, 200, { sessionId, startCursor: state.cursor, frames });
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-converse-stream',
        kind: 'exact',
        path: '/listen-speak/api/converse-stream',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            send(res, 200, await converse(body));
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-converse-stop',
        kind: 'exact',
        path: '/listen-speak/api/converse-stream/stop',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          engine.requestVoiceStop();
          send(res, 200, { stopped: true });
        },
      },
      {
        name: 'listen-speak-speakers',
        kind: 'exact',
        path: '/listen-speak/api/speakers',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
          send(res, 200, { speakers: engine.speakers(), recognitions: engine.recentRecognitions() });
        },
      },
      {
        name: 'listen-speak-speakers-enroll',
        kind: 'exact',
        path: '/listen-speak/api/speakers/enroll',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const wavPath = asString(body.wavPath);
            const result = wavPath
              ? await engine.enrollFromWav({ name: body.name, wavPath })
              : await engine.enrollFromMic({ name: body.name, seconds: asNumber(body.seconds, 8) });
            send(res, 200, result);
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-speakers-reinforce',
        kind: 'exact',
        path: '/listen-speak/api/speakers/reinforce',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const wavPath = asString(body.wavPath);
            const result = wavPath
              ? await engine.reinforceFromWav({ id: asString(body.id), wavPath })
              : engine.reinforceLast(asString(body.id), asNumber(body.index, 0));
            send(res, 200, result);
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-speakers-remove',
        kind: 'exact',
        path: '/listen-speak/api/speakers/remove',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            send(res, 200, engine.removeSpeakerVoice(asString(body.id)));
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-speakers-test',
        kind: 'exact',
        path: '/listen-speak/api/speakers/test',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const wavPath = asString(body.wavPath);
            if (!wavPath) return send(res, 400, { error: '给个 wavPath。' });
            send(res, 200, await engine.testVoice(wavPath));
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-changelog',
        kind: 'exact',
        path: '/listen-speak/api/changelog',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
          try {
            const path = fileURLToPath(new URL('./CHANGELOG.md', import.meta.url));
            send(res, 200, { text: readFileSync(path, 'utf8') });
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-status',
        kind: 'exact',
        path: '/listen-speak/api/status',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
          send(res, 200, engine.status);
        },
      },
      {
        name: 'listen-speak-health',
        kind: 'exact',
        path: '/listen-speak/api/health',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
          try {
            send(res, 200, await engine.health());
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-sessions',
        kind: 'exact',
        path: '/listen-speak/api/sessions',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
          try {
            const controller = ctx.get?.('sessionController');
            if (!controller) return send(res, 500, { error: '没有 sessionController。' });
            const list = await controller.list({}, AbortSignal.timeout(10_000));
            send(res, 200, {
              items: (list.items || []).map((item) => ({
                sessionId: item.sessionId,
                title: item.projections?.values?.title ?? '',
                updatedAt: item.updatedAt,
                blank: item.blank,
                running: item.running,
                agentAvailable: item.agentAvailable,
              })),
            });
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-session-create',
        kind: 'exact',
        path: '/listen-speak/api/session-create',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const controller = ctx.get?.('sessionController');
            if (!controller) return send(res, 500, { error: '没有 sessionController。' });
            const created = await controller.create({});
            send(res, 200, created);
          } catch (error) {
            fail(res, error);
          }
        },
      },
      {
        name: 'listen-speak-converse',
        kind: 'exact',
        path: '/listen-speak/api/converse',
        handler: async (req, res) => {
          if (!guard(req, res)) return;
          if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
          try {
            const body = await readJson(req);
            const controller = ctx.get?.('sessionController');
            if (!controller) return send(res, 500, { error: '没有 sessionController，接不进会话。' });

            const provided = asString(body.text);
            const heard = provided
              ? { text: provided, hint: '' }
              : await engine.listen({
                  untilSilence: true,
                  seconds: body.seconds,
                  device: asString(body.device),
                  language: asString(body.language),
                });
            if (!heard.text) return send(res, 200, { spoken: false, reason: heard.hint || '没听见' });

            const sessionId =
              asString(body.sessionId) || engine.config.voiceSessionId || (await pickSession(controller));
            if (!sessionId) return send(res, 500, { error: '找不到可以说话的会话。' });

            const state = await controller.state({ sessionId }, AbortSignal.timeout(10_000));
            await controller.prompt(
              {
                requestId: `voice-${Date.now().toString(36)}`,
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text: withToneHint(heard.text, heard.voice?.emotion) }],
                clientTimeZone: 'Asia/Shanghai',
              },
              AbortSignal.timeout(20_000),
            );

            const waited = await controller.wait(
              {
                sessionId,
                afterSeq: state.cursor,
                timeoutMs: Math.min(cfg.asrTimeoutMs + 120_000, 240_000),
                maxMessages: 40,
              },
              AbortSignal.timeout(300_000),
            );

            const reply = extractAssistantText(waited.output?.records ?? []);
            if (!reply) return send(res, 200, { spoken: false, transcript: heard.text, reason: '回答是空的' });

            const spoken = await engine.speak({
              text: reply,
              play: body.play !== false,
              stream: true,
              bargeIn: true,
              engine: asString(body.engine) || undefined,
              voiceId: asString(body.voiceId) || undefined,
            });
            send(res, 200, {
              spoken: true,
              transcript: heard.text,
              reply,
              interrupted: spoken.interrupted,
              seconds: spoken.seconds,
            });
          } catch (error) {
            fail(res, error);
          }
        },
      },
    ];

    for (const route of routes) {
      const dispose = scope.webServer.register(route);
      if (typeof scope.effect === 'function') {
        scope.effect(() => dispose, `listen-speak.route(${route.path})`);
      }
    }
    engine.bindWake(() => converse({ loop: true, voiceId: engine.config.ttsVoiceId }, true));
    scope.effect?.(() => () => {
      engine.bindWake(null);
      engine.requestVoiceStop();
    }, 'listen-speak.wake()');
  });
}
