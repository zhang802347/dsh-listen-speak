import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { apply } from '../index.js';
import { ListeningEngine } from '../lib/engine.js';
import { matchWake, hangup } from '../lib/wake.js';
import { readSettings } from '../lib/settings.js';

function fixture(t) {
  const workDir = mkdtempSync(join(tmpdir(), 'wake-test-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  return { workDir, settingsFile: join(workDir, 'settings.json') };
}

test('整句匹配、同音白名单、移除名字、拒绝闲聊和单字', () => {
  for (const s of ['小鲸！','喂，小京，在吗？','晶晶','鲸鱼娘','大飞鱼','小鲸，小鲸']) assert.ok(matchWake(s));
  for (const s of ['鲸','今天吃什么','我见过小鲸','小鲸鱼','鲸鲸是我朋友','小鲸，你好','']) assert.ok(!matchWake(s));
  assert.ok(!matchWake('小晶', '月亮'));
  assert.ok(matchWake('月亮', '月亮，星星'));
  for (const s of ['挂断！','结束','再见。','停一下']) assert.ok(hangup(s));
  assert.ok(!hangup('结束以后去哪里'));
});

test('默认关闭、设置持久化、空词拒绝、Key 不回显', t => {
  const cfg = fixture(t);
  const e = new ListeningEngine(cfg);
  assert.equal(e.status.wakeEnabled, false);
  assert.throws(() => e.applySettings({ wakeEnabled: 'true' }));
  assert.throws(() => e.applySettings({ wakeWords: '津、挂断' }));
  const s = e.applySettings({ wakeEnabled: true, wakeWords: '月亮,月亮', toneAdapt: false, cloudKey: 'dummy' });
  assert.equal(s.cloudKey, undefined);
  assert.equal(readSettings(cfg.settingsFile).wakeEnabled, true);
  const restored = new ListeningEngine(cfg);
  assert.equal(restored.config.wakeWords, '月亮');
  assert.equal(restored.config.toneAdapt, false);
  assert.equal(restored.status.wakeEnabled, true);
  restored.stop(); e.stop();
});

test('待机转写固定本地，测试不进会话、不留音频，失败也清理', async t => {
  const cfg = fixture(t);
  const e = new ListeningEngine({ ...cfg, asrProvider: 'cloud' });
  e.pickDevice = async () => 'mock';
  e.recordWake = async () => ({ reason: 'silence', speech: true, pcm: Buffer.alloc(16000), sampleRate: 16000 });
  e.cloudAsr.transcribe = () => assert.fail('不允许云转写');
  e.asr.transcribe = async ({wav}) => { assert.ok(existsSync(wav)); return { text: '鲸鲸' }; };
  assert.deepEqual(await e.testWake(), { matched: true });
  e.asr.transcribe = async () => { throw Error('ASR failed'); };
  await assert.rejects(e.testWake(), /ASR failed/);
  assert.deepEqual(readdirSync(cfg.workDir), []);
  assert.deepEqual(e.recentRecognitions(), []);
  e.stop();
});

test('手动优先、关闭和卸载取消延迟命中；重复呼叫拒绝', async t => {
  const e = new ListeningEngine(fixture(t));
  let hits = 0, active = 0;
  e.detectWake = async signal => {
    active++;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    active--;
    return true;
  };
  e.bindWake(async () => { hits++; });
  e.applySettings({ wakeEnabled: true });
  await sleep(30);
  assert.equal(active, 1);
  await e.serial(() => assert.equal(active, 0));
  await e.withCall(false, async () => {
    await assert.rejects(e.withCall(false, () => {}));
    await assert.rejects(e.serial(() => {}));
  });
  e.applySettings({ wakeEnabled: true });
  await sleep(30);
  e.applySettings({ wakeEnabled: false });
  await e.drain();
  assert.equal(active, 0);
  e.applySettings({ wakeEnabled: true });
  await sleep(30);
  e.stop(); await e.drain();
  assert.equal(hits, 0); assert.equal(active, 0);
});

test('自动通话中关闭开关，撤销通话，不重启待机', async t => {
  const e = new ListeningEngine(fixture(t));
  e.applySettings({ wakeEnabled: true });
  let called = 0;
  e.detectWake = async () => true;
  e.bindWake(() => e.withCall(true, async call => {
    called++;
    await new Promise(resolve => call.signal.addEventListener('abort', resolve, { once: true }));
  }));
  await sleep(40);
  assert.equal(e.status.inCall, true);
  e.applySettings({ wakeEnabled: false });
  await sleep(30);
  assert.equal(e.status.inCall, false);
  assert.equal(called, 1);
  e.stop();
});

test('路由 → 自动接通 → 过滤重喊 → 指定会话 → 流式播报 → 语音挂断 → 恢复待机 → 面板关闭', async t => {
  const routes = {}, dispose = [], sent = [], spoken = [];
  const lines = ['小鲸', '今天天气如何', '再见'];
  let cues = 0, detects = 0;
  const proto = ListeningEngine.prototype;
  t.mock.method(proto, 'detectWake', async signal => {
    if (++detects === 1) return true;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return false;
  });
  t.mock.method(proto, 'acknowledge', async () => { cues++; });
  t.mock.method(proto, 'listen', async () => ({ text: lines.shift() }));
  t.mock.method(proto, 'openStreamSpeaker', async () => ({
    say: line => spoken.push(line), stop() {}, end: async () => ({ seconds: 1 }),
  }));
  const controller = {
    prompt: async body => sent.push([body.sessionId, body.content[0].text]),
    async *follow() {
      yield { type: 'assistant-stream', frame: { type: 'chunk', chunk: { type: 'text-delta', text: '晴天。' } } };
      yield { type: 'assistant-stream', frame: { type: 'end' } };
    },
  };
  const ctx = { tools: { register: () => () => {} }, get: () => controller,
    effect: fn => dispose.push(fn()), inject: (_, fn) => fn(ctx),
    webServer: { register: route => { routes[route.path] = route.handler; return () => {}; } } };
  apply(ctx, fixture(t));
  t.after(() => dispose.reverse().forEach(fn => fn()));
  async function api(path, body) {
    let result;
    await routes['/listen-speak/api/' + path]({ method: body ? 'POST' : 'GET', socket: {remoteAddress:'127.0.0.1'},
      headers: {'content-type':'application/json'}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } },
      { writeHead: code => assert.equal(code, 200), end: data => { result = JSON.parse(data); } });
    return result;
  }
  await api('config', { voiceSessionId: 'chosen', wakeEnabled: true });
  await sleep(1100);
  assert.equal(cues, 1); assert.equal(detects, 2);
  assert.deepEqual(sent, [['chosen','今天天气如何']]);
  assert.deepEqual(spoken, ['晴天。']);
  assert.equal((await api('status')).inCall, false);
  await api('config', { wakeEnabled: false });
  assert.equal((await api('status')).wakeEnabled, false);
});
