/**
 * 浏览器半边：侧边栏一个入口 + 整页 + 设置页那张卡。
 *
 * 三个位置，抄识海的注册方式：
 *   1. sidebar.panellist —— 左边那一排图标里加一个「听」
 *   2. main              —— 点图标切进去的整页（key 和图标 id 一样）
 *   3. plugins.bundle.config —— 设置 → 插件 → 听与说 页面上的卡
 *
 * 手写 __ModuleLoader__ 格式，不引别的客户端包；每个注册都包 try/catch，
 * 挂不上最多少一个入口，不连累界面。
 */
window.__ModuleLoader__.load({
  id: 'dsh-listen-speak',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const PACKAGE_NAME = 'dsh-listen-speak';
    const ID = 'listen-speak';
    const API = '/listen-speak/api';

    const label = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 };
    const field = {
      background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 8,
      padding: '6px 8px',
      fontSize: 13,
      fontFamily: 'inherit',
    };
    const button = {
      background: 'var(--dsw-alias-bg-base)',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l2)',
      borderRadius: 8,
      padding: '6px 12px',
      fontSize: 13,
      cursor: 'pointer',
      fontFamily: 'inherit',
    };
    const primary = {
      ...button,
      background: 'transparent',
      border: '1.5px solid var(--dsw-alias-brand-primary)',
      fontWeight: 600,
    };
    const row = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' };
    const chip = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '2px 8px',
      borderRadius: 999,
      background: 'var(--dsw-alias-bg-base)',
      border: '1px solid var(--dsw-alias-border-l1)',
      fontSize: 12,
    };

    const STATUS = {
      idle: { label: '待机', color: 'var(--dsw-alias-state-idle-primary)' },
      listening: { label: '在听', color: 'var(--dsw-alias-state-success-primary)' },
      standby: { label: '等唤醒词', color: 'var(--dsw-alias-state-success-primary)' },
      thinking: { label: '在想', color: 'var(--dsw-alias-state-warn-primary)' },
      speaking: { label: '在说', color: 'var(--dsw-alias-brand-primary)' },
    };

    const EMOTION = {
      angry: '生气',
      disgusted: '嫌弃',
      fearful: '害怕',
      happy: '开心',
      neutral: '平静',
      other: '说不上',
      sad: '难过',
      surprised: '惊讶',
      unknown: '听不出',
    };

    function statusText(status) {
      const item = STATUS[status?.state] || STATUS.idle;
      const seconds = Math.floor((status?.elapsedMs || 0) / 1000);
      const tail = status?.state && status.state !== 'idle' && seconds >= 1 ? ` ${seconds}s` : '';
      return `${item.label}${tail}`;
    }
    const panel = {
      display: 'grid',
      gap: 10,
      padding: 12,
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 10,
      background: 'var(--dsw-alias-bg-layer-1)',
      minWidth: 0,
    };

    async function api(path, init) {
      const response = await fetch(`${API}${path}`, {
        headers: { 'content-type': 'application/json' },
        ...init,
      });
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      return body;
    }

    /** 模糊匹配：先看包含，再看字是否按顺序出现。返回分数，0 表示不匹配。 */
    function fuzzyScore(text, query) {
      const t = String(text ?? '').toLowerCase();
      const q = String(query ?? '').trim().toLowerCase();
      if (!q) return 1;
      const at = t.indexOf(q);
      if (at >= 0) return 100 - at;
      let cursor = 0;
      for (const ch of q) {
        const found = t.indexOf(ch, cursor);
        if (found < 0) return 0;
        cursor = found + 1;
      }
      return 10;
    }

    function Dot({ ok }) {      return h('span', {
        style: {
          width: 8,
          height: 8,
          borderRadius: 999,
          display: 'inline-block',
          background: ok
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-state-error-primary)',
        },
      });
    }

    function Studio(props) {
      const full = props?.variant === 'page';
      const [config, setConfig] = React.useState(null);
      const [checks, setChecks] = React.useState(null);
      const [sessions, setSessions] = React.useState([]);
      const [status, setStatus] = React.useState({ state: 'idle', elapsedMs: 0, detail: '' });
      const [sessionQuery, setSessionQuery] = React.useState('');
      const [sessionOpen, setSessionOpen] = React.useState(false);
      const [busy, setBusy] = React.useState('');
      const [error, setError] = React.useState('');
      const [heard, setHeard] = React.useState('');
      const [draft, setDraft] = React.useState('今天下雨，早点回家。');
      const [cloneName, setCloneName] = React.useState('');
      const [cloneText, setCloneText] = React.useState('');
      const [cloneWav, setCloneWav] = React.useState('');
      const [cloneInfo, setCloneInfo] = React.useState('');
      const [showCloud, setShowCloud] = React.useState(false);
      const [showChangelog, setShowChangelog] = React.useState(false);
      const [changelog, setChangelog] = React.useState('');
      const [speakers, setSpeakers] = React.useState([]);
      const [recognitions, setRecognitions] = React.useState([]);
      const [spkName, setSpkName] = React.useState('');
      const [spkBusy, setSpkBusy] = React.useState('');

      const load = React.useCallback(async () => {
        try {
          setConfig(await api('/config'));
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      }, []);

      const loadHealth = React.useCallback(async () => {
        try {
          setChecks((await api('/health')).checks);
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      }, []);

      const loadSessions = React.useCallback(async () => {
        try {
          setSessions((await api('/sessions')).items || []);
        } catch {
          setSessions([]);
        }
      }, []);

      React.useEffect(() => {
        load();
        loadHealth();
        loadSessions();
      }, [load, loadHealth, loadSessions]);

      // 实时状态：她是在听、在想，还是在说。
      React.useEffect(() => {
        let alive = true;
        const tick = async () => {
          try {
            const next = await api('/status');
            if (alive) setStatus(next);
          } catch {
            /* 插件没在跑就算了 */
          }
        };
        tick();
        const timer = setInterval(tick, 700);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      const settings = config?.settings;
      const sessionLabel = (session) =>
        `${session.title || session.sessionId.slice(0, 18)}${session.blank ? '（空会话）' : ''}`;
      const currentSession = sessions.find((session) => session.sessionId === settings?.voiceSessionId);
      const filteredSessions = React.useMemo(() => {
        if (!sessionOpen) return [];
        const scored = sessions
          .map((session) => ({
            session,
            score: fuzzyScore(`${session.title || ''} ${session.sessionId}`, sessionQuery),
          }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score);
        return scored.slice(0, 8).map((item) => item.session);
      }, [sessions, sessionQuery, sessionOpen]);
      const sovitsVoices = config?.voices?.sovits || [];
      const cloudVoices = config?.voices?.cloud || [];
      const breezeVoices = config?.voices?.breeze || [];
      const systemVoices = config?.voices?.system || [];
      const voiceOptions =
        settings?.ttsEngine === 'system'
          ? systemVoices.map((name) => ({ value: name, label: name }))
          : settings?.ttsEngine === 'sovits'
            ? sovitsVoices.map((voice) => ({ value: voice.id, label: voice.label }))
            : settings?.ttsEngine === 'cloud'
              ? cloudVoices.map((voice) => ({ value: voice.id, label: voice.label }))
              : breezeVoices.map((voice) => ({ value: voice.id, label: voice.label }));
      const voiceValue = voiceOptions.some((option) => option.value === settings?.ttsVoiceId)
        ? settings.ttsVoiceId
        : (voiceOptions[0]?.value ?? '');

      const listen = async () => {
        setBusy('listen');
        setError('');
        setHeard('');
        try {
          const result = await api('/listen', {
            method: 'POST',
            body: JSON.stringify({
              seconds: settings?.recordSeconds,
              untilSilence: true,
              device: settings?.micDevice || '',
            }),
          });
          setHeard(
            result.text
              ? `听见：${result.text}`
              : result.hint || '（录到了，但没听出人话）',
          );
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setBusy('');
        }
      };

      const speak = async () => {
        if (!draft.trim()) return;
        setBusy('speak');
        setError('');
        setHeard('');
        try {
          const result = await api('/speak', {
            method: 'POST',
            body: JSON.stringify({
              text: draft,
              engine: settings?.ttsEngine,
              voiceId: settings?.ttsVoiceId,
              stream: true,
              bargeIn: true,
            }),
          });
          setHeard(
            result.interrupted
              ? '被打断了。'
              : `念完了（${result.engine} · ${result.voice}，${result.seconds} 秒音频，用了 ${result.elapsedSeconds} 秒）`,
          );
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setBusy('');
        }
      };

      const save = async (patch) => {
        setError('');
        try {
          const result = await api('/config', { method: 'POST', body: JSON.stringify(patch) });
          setConfig((current) => ({ ...current, settings: result.settings }));
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      };

      const converse = async () => {
        if (busy === 'converse') return;
        setBusy('converse');
        setError('');
        setHeard('');
        try {
          const result = await api('/converse-stream', {
            method: 'POST',
            body: JSON.stringify({
              seconds: settings?.recordSeconds,
              idleSeconds: 30,
              device: settings?.micDevice || '',
              engine: settings?.ttsEngine,
              voiceId: settings?.ttsVoiceId,
              sessionId: settings?.voiceSessionId || '',
              loop: true,
            }),
          });
          const lines = (result.turns || [])
            .filter((turn) => turn.spoken)
            .map((turn) => `你说：${turn.transcript}\n我答：${turn.reply}`)
            .join('\n\n');
          const tail = result.endedBy ? `\n（${result.endedBy}）` : '';
          setHeard((lines || `没接上：${result.reason || '没听见'}`) + tail);
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setBusy('');
        }
      };

      const hangup = async () => {
        await api('/converse-stream/stop', { method: 'POST', body: '{}' }).catch(e => setError(e.message));
      };

      const testWake = async () => {
        setBusy('wake');
        setError('');
        try {
          const result = await api('/wake-test', { method: 'POST', body: '{}' });
          setHeard(result.matched ? '唤醒词匹配成功（测试未接通）' : '未匹配，请单独喊一次名字。');
        } catch (e) { setError(e.message); }
        finally { setBusy(''); }
      };

      const recordReference = async () => {
        setBusy('clone-record');
        setError('');
        setCloneInfo('');
        try {
          const result = await api('/clone/record', {
            method: 'POST',
            body: JSON.stringify({ seconds: 20 }),
          });
          setCloneWav(result.wav);
          setCloneInfo(`录好了 ${result.seconds} 秒。把刚才说的字，一个字一个字抄进文字稿。`);
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setBusy('');
        }
      };

      const saveClone = async () => {
        setBusy('clone-save');
        setError('');
        try {
          await api('/clone', {
            method: 'POST',
            body: JSON.stringify({ name: cloneName, text: cloneText, wavPath: cloneWav }),
          });
          setCloneInfo('存好了，音色下拉里能选它。');
          setCloneName('');
          setCloneText('');
          setCloneWav('');
          await load();
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setBusy('');
        }
      };

      const dropClone = async (id) => {
        setError('');
        try {
          await api('/clone/remove', { method: 'POST', body: JSON.stringify({ id }) });
          await load();
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      };

      if (props?.view === 'summary') {
        const okCount = checks ? checks.filter((check) => check.ok).length : null;
        return h('span', { style: label }, okCount === null ? '检查中…' : `${okCount}/${checks.length} 就绪`);
      }

      const sessionRow = settings
        ? h(
            'div',
            { style: { ...row, alignItems: 'flex-start' } },
            h('span', { style: { ...label, paddingTop: 6 } }, '对话发到'),
            h(
              'div',
              { style: { position: 'relative', flex: 1, minWidth: 240 } },
              h('input', {
                style: { ...field, width: '100%', boxSizing: 'border-box' },
                placeholder: '搜会话标题，或者选「自动」',
                value:
                  sessionQuery ||
                  (currentSession ? sessionLabel(currentSession) : '自动（最近动过的那一个）'),
                onFocus: () => {
                  setSessionOpen(true);
                  setSessionQuery('');
                },
                onChange: (event) => {
                  setSessionQuery(event.target.value);
                  setSessionOpen(true);
                },
                onBlur: () => {
                  setTimeout(() => {
                    setSessionOpen(false);
                    setSessionQuery('');
                  }, 150);
                },
              }),
              sessionOpen
                ? h(
                    'div',
                    {
                      style: {
                        position: 'absolute',
                        top: '100%',
                        left: 0,
                        right: 0,
                        zIndex: 30,
                        marginTop: 4,
                        background: 'var(--dsw-alias-bg-overlay)',
                        border: '1px solid var(--dsw-alias-border-l1)',
                        borderRadius: 8,
                        boxShadow: '0 8px 24px rgba(0,0,0,.18)',
                        maxHeight: 240,
                        overflow: 'auto',
                        padding: 4,
                      },
                    },
                    h(
                      'div',
                      {
                        style: { padding: '6px 10px', cursor: 'pointer', fontSize: 13 },
                        onMouseDown: () => {
                          save({ voiceSessionId: '' });
                          setSessionOpen(false);
                          setSessionQuery('');
                        },
                      },
                      '自动（最近动过的那一个）',
                    ),
                    filteredSessions.length > 0
                      ? filteredSessions.map((session) =>
                          h(
                            'div',
                            {
                              key: session.sessionId,
                              style: { padding: '6px 10px', cursor: 'pointer', fontSize: 13 },
                              onMouseDown: () => {
                                save({ voiceSessionId: session.sessionId });
                                setSessionOpen(false);
                                setSessionQuery('');
                              },
                            },
                            sessionLabel(session),
                          ),
                        )
                      : h(
                          'div',
                          { style: { ...label, padding: '6px 10px' } },
                          '没有匹配的会话',
                        ),
                  )
                : null,
            ),
            h(
              'button',
              {
                style: button,
                onClick: () => {
                  loadSessions();
                  loadHealth();
                },
              },
              '刷新会话',
            ),
          )
        : null;

      const header = h(
        'div',
        { style: { ...row, justifyContent: 'space-between' } },
        h(
          'div',
          { style: { display: 'grid', gap: 2 } },
          h('strong', { style: { fontSize: full ? 16 : 14 } }, '听与说'),
          h('span', { style: label }, '本机麦克风 · 本机合成'),
        ),
        h(
          'div',
          { style: row },
          h('button', { style: button, onClick: loadHealth }, '刷新状态'),
        ),
      );

      const statusRow = checks
        ? h(
            'div',
            { style: row },
            checks.map((check, index) =>
              h(
                'span',
                { key: index, style: chip, title: check.detail || '' },
                h(Dot, { ok: check.ok }),
                check.name,
              ),
            ),
          )
        : h('span', { style: label }, '状态检查中…');

      const hearPanel = settings
        ? h(
            'div',
            { style: panel },
            h('strong', { style: { fontSize: 13 } }, '听'),
            h(
              'div',
              { style: row },
              h('span', { style: label }, '麦克风'),
              h(
                'select',
                {
                  style: { ...field, flex: 1, minWidth: 180 },
                  value: config.settings.micDevice || '',
                  onChange: (event) => save({ micDevice: event.target.value }),
                },
                h('option', { value: '' }, `自动（${config.defaultDevice || '未找到'}）`),
                (config.devices || []).map((device) => h('option', { key: device, value: device }, device)),
              ),
            ),
            h(
              'div',
              { style: row },
              h('span', { style: label }, '录'),
              h('input', {
                style: { ...field, width: 64 },
                type: 'number',
                min: 1,
                max: settings.maxRecordSeconds,
                value: settings.recordSeconds,
                onChange: (event) =>
                  setConfig((current) => ({
                    ...current,
                    settings: { ...current.settings, recordSeconds: Number(event.target.value) },
                  })),
                onBlur: (event) => save({ recordSeconds: Number(event.target.value) }),
              }),
              h('span', { style: label }, '秒'),
              h(
                'button',
                { style: primary, disabled: Boolean(busy || status.inCall), onClick: listen },
                busy === 'listen' ? '在听…' : '听我一句',
              ),
              h(
                'span',
                { style: chip, title: status?.detail || '' },
                h('span', {
                  style: {
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    display: 'inline-block',
                    background: (STATUS[status?.state] || STATUS.idle).color,
                  },
                }),
                statusText(status),
              ),
              h(
                'button',
                { style: primary, disabled: Boolean(busy || status.inCall), onClick: converse },
                busy === 'converse' || status.inCall ? '通话中' : '呼叫',
              ),
              busy === 'converse' || status.inCall || busy === 'wake'
                ? h(
                    'button',
                    {
                      style: {
                        ...button,
                        color: 'var(--dsw-alias-state-error-primary)',
                        borderColor: 'var(--dsw-alias-state-error-primary)',
                      },
                      onClick: hangup,
                    },
                    busy === 'wake' ? '停止测试' : '挂断',
                  )
                : null,
            ),
            h('div', { style: row },
              h('label', { style: row }, h('input', {
                type: 'checkbox', checked: status.wakeEnabled ?? settings.wakeEnabled,
                onChange: e => save({ wakeEnabled: e.target.checked }),
              }), '待机监听'),
              h('input', { style: { ...field, flex: 1, minWidth: 140 }, 'aria-label': '唤醒词',
                key: settings.wakeWords, defaultValue: settings.wakeWords,
                onBlur: e => {
                  const value = e.target.value;
                  e.target.value = settings.wakeWords;
                  if (value !== settings.wakeWords) save({ wakeWords: value });
                },
              }),
              h('button', { style: button, disabled: Boolean(busy || status.inCall), onClick: testWake },
                busy === 'wake' ? '请喊名字…' : '测试唤醒词')),
            h('div', { style: label }, '每个名字 2–16 字，用顿号分隔。单独喊名字，听到提示音再说。测试只听一次，不接通。'),
            h('div', { style: label }, '开启后关闭面板仍在本地听，重启也保留。接通后按所选耳朵转写并发到会话；说「挂断」回到待机，取消勾选才关闭监听。'),
            status.wakeError && h('div', { role: 'alert' }, status.wakeError),
            h('div', {
              style: {
                ...field,
                minHeight: 72,
                whiteSpace: 'pre-wrap',
                color: heard && !error ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
              },
            }, heard && busy === '' ? heard : '听见的话会出现在这里'),
          )
        : null;

      const speakPanel = settings
        ? h(
            'div',
            { style: panel },
            h('strong', { style: { fontSize: 13 } }, '说'),
            h(
              'div',
              { style: row },
              h('span', { style: label }, '引擎'),
              h(
                'select',
                {
                  style: field,
                  value: settings.ttsEngine,
                  onChange: (event) => {
                    const nextEngine = event.target.value;
                    const nextVoice =
                      nextEngine === 'system'
                        ? systemVoices[0] || ''
                        : nextEngine === 'sovits'
                          ? sovitsVoices[0]?.id || 'feiyu'
                          : nextEngine === 'cloud'
                            ? cloudVoices[0]?.id || 'alloy'
                            : breezeVoices[0]?.id || 'gentle';
                    save({ ttsEngine: nextEngine, ttsVoiceId: nextVoice });
                  },
                },
                h('option', { value: 'breeze' }, 'Breeze（自然，慢）'),
                h('option', { value: 'sovits' }, 'CosyVoice（快）'),
                h('option', { value: 'cloud' }, '云端（要 Key）'),
                h('option', { value: 'system' }, 'Windows（机器音）'),
              ),
              h('span', { style: label }, '音色'),
              h(
                'select',
                {
                  style: { ...field, minWidth: 140 },
                  value: voiceValue,
                  onChange: (event) => save({ ttsVoiceId: event.target.value }),
                },
                voiceOptions.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
              ),
            ),
            h(
              'div',
              { style: { display: 'grid', gap: 4 } },
              h('span', { style: label }, '语气（自定义）'),
              h('input', {
                style: { ...field, width: '100%', boxSizing: 'border-box' },
                value: settings.ttsStyle,
                onChange: (event) =>
                  setConfig((current) => ({
                    ...current,
                    settings: { ...current.settings, ttsStyle: event.target.value },
                  })),
                onBlur: (event) => save({ ttsStyle: event.target.value }),
              }),
            ),
            h('textarea', {
              style: { ...field, minHeight: 88, resize: 'vertical', width: '100%', boxSizing: 'border-box' },
              value: draft,
              onChange: (event) => setDraft(event.target.value),
            }),
            h(
              'div',
              { style: { ...row, justifyContent: 'flex-end' } },
              h(
                'button',
                { style: primary, disabled: busy === 'speak', onClick: speak },
                busy === 'speak' ? '在念…' : '念出来',
              ),
            ),
          )
        : null;

      const clones = config?.voices?.clones || [];
      const clonePanel = settings
        ? h(
            'div',
            { style: panel },
            h('strong', { style: { fontSize: 13 } }, '克隆音色'),
            h(
              'span',
              { style: label },
              '一段安静的录音，20 秒左右；再把它说的字逐字抄下来。别带音乐和别人的声音。',
            ),
            h(
              'div',
              { style: row },
              h(
                'button',
                { style: primary, disabled: busy === 'clone-record', onClick: recordReference },
                busy === 'clone-record' ? '在录…' : '录 20 秒参考',
              ),
              cloneWav ? h('span', { style: label }, '参考录音已就绪') : null,
            ),
            h('input', {
              style: { ...field, width: '100%', boxSizing: 'border-box' },
              placeholder: '刚才那段录音说的是什么（逐字，一个字都不能少）',
              value: cloneText,
              onChange: (event) => setCloneText(event.target.value),
            }),
            h(
              'div',
              { style: row },
              h('input', {
                style: { ...field, flex: 1, minWidth: 180 },
                placeholder: '给这个音色起个名字',
                value: cloneName,
                onChange: (event) => setCloneName(event.target.value),
              }),
              h(
                'button',
                { style: primary, disabled: !cloneWav || busy === 'clone-save', onClick: saveClone },
                busy === 'clone-save' ? '存…' : '存成音色',
              ),
            ),
            cloneInfo ? h('span', { style: label }, cloneInfo) : null,
            clones.length > 0
              ? h(
                  'div',
                  { style: row },
                  clones.map((clone) =>
                    h(
                      'span',
                      { key: clone.id, style: chip },
                      clone.name,
                      h(
                        'button',
                        {
                          style: {
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--dsw-alias-state-error-primary)',
                            cursor: 'pointer',
                            padding: '0 0 0 6px',
                            fontSize: 13,
                          },
                          onClick: () => dropClone(clone.id),
                        },
                        '×',
                      ),
                    ),
                  ),
                )
              : null,
          )
        : null;

      const cloudPanel = settings
        ? h(
            'div',
            { style: panel },
            h(
              'div',
              { style: { ...row, justifyContent: 'space-between' } },
              h('strong', { style: { fontSize: 13 } }, '云端（OpenAI 兼容接口）'),
              h(
                'button',
                { style: button, onClick: () => setShowCloud((value) => !value) },
                showCloud ? '收起' : '展开',
              ),
            ),
            showCloud
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { style: row },
                    h('span', { style: label }, '地址'),
                    h('input', {
                      style: { ...field, flex: 1, minWidth: 220 },
                      defaultValue: settings.cloudBaseUrl || '',
                      placeholder: 'https://api.openai.com/v1',
                      onBlur: (event) => save({ cloudBaseUrl: event.target.value.trim() }),
                    }),
                    h('span', { style: label }, 'Key'),
                    h('input', {
                      style: { ...field, width: 220 },
                      type: 'password',
                      defaultValue: '',
                      placeholder: settings.cloudKeySet ? '已保存，留空不改' : 'sk-…',
                      onBlur: (event) => {
                        const value = event.target.value.trim();
                        if (value) save({ cloudKey: value, cloudAsrKey: value });
                      },
                    }),
                  ),
                  h(
                    'div',
                    { style: row },
                    h('span', { style: label }, '嘴模型'),
                    h('input', {
                      style: { ...field, width: 180 },
                      defaultValue: settings.cloudModel || '',
                      onBlur: (event) => save({ cloudModel: event.target.value.trim() }),
                    }),
                    h('span', { style: label }, '耳'),
                    h(
                      'select',
                      {
                        style: field,
                        value: settings.asrProvider,
                        onChange: (event) => save({ asrProvider: event.target.value }),
                      },
                      h('option', { value: 'local' }, '本机 Whisper'),
                      h('option', { value: 'cloud' }, '云端'),
                    ),
                    h('span', { style: label }, '耳模型'),
                    h('input', {
                      style: { ...field, width: 140 },
                      defaultValue: settings.cloudAsrModel || '',
                      onBlur: (event) => save({ cloudAsrModel: event.target.value.trim() }),
                    }),
                  ),
                  h(
                    'span',
                    { style: label },
                    'Key 明文存在本机 settings.json；只发给你填的那个地址。没配也能用，别选云端就行。',
                  ),
                )
              : null,
          )
        : null;

      // 认人小窗的数据，2.5 秒拉一次。
      React.useEffect(() => {
        let alive = true;
        const tick = async () => {
          try {
            const data = await api('/speakers');
            if (!alive) return;
            setSpeakers(data.speakers || []);
            setRecognitions(data.recognitions || []);
          } catch {
            /* 没开也没关系 */
          }
        };
        tick();
        const timer = setInterval(tick, 2500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      const enrollSpeaker = async () => {
        if (!spkName.trim()) return;
        setSpkBusy('enroll');
        setError('');
        try {
          await api('/speakers/enroll', {
            method: 'POST',
            body: JSON.stringify({ name: spkName.trim(), seconds: 8 }),
          });
          setSpkName('');
        } catch (failure) {
          setError(String(failure.message ?? failure));
        } finally {
          setSpkBusy('');
        }
      };

      const reinforce = async (id, index) => {
        try {
          await api('/speakers/reinforce', {
            method: 'POST',
            body: JSON.stringify({ id, index }),
          });
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      };

      const dropSpeaker = async (id) => {
        try {
          await api('/speakers/remove', { method: 'POST', body: JSON.stringify({ id }) });
        } catch (failure) {
          setError(String(failure.message ?? failure));
        }
      };

      const speakName = (entry) => {
        if (entry?.best?.name && !entry.none) return `${entry.best.name}（${entry.best.score}）`;
        return '没认出来';
      };

      const emotionText = (entry) => {
        const label = entry?.emotion?.label;
        if (!label) return '';
        return EMOTION[label] || label;
      };

      const openChangelog = async () => {
        const next = !showChangelog;
        setShowChangelog(next);
        if (next && !changelog) {
          try {
            setChangelog((await api('/changelog')).text || '');
          } catch {
            setChangelog('读不到更新说明。');
          }
        }
      };

      const timeText = (time) => {
        const date = new Date(time);
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      };

      const speakerRow = (entry, index) =>
        h(
          'div',
          {
            key: `${entry.time}-${index}`,
            style: {
              display: 'grid',
              gap: 4,
              padding: '6px 8px',
              border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 8,
              fontSize: 12,
            },
          },
          h(
            'div',
            { style: { ...row, justifyContent: 'space-between' } },
            h('span', null, `${timeText(entry.time)} · ${speakName(entry)}${emotionText(entry) ? ` · ${emotionText(entry)}` : ''}`),
            h('span', { style: label }, entry.text || ''),
          ),
          entry.ambiguous && entry.best && entry.second
            ? h(
                'div',
                { style: row },
                h('span', { style: label }, '这句更像：'),
                h(
                  'button',
                  { style: button, onClick: () => reinforce(entry.best.id, index) },
                  `${entry.best.name}（${entry.best.score}）`,
                ),
                h(
                  'button',
                  { style: button, onClick: () => reinforce(entry.second.id, index) },
                  `${entry.second.name}（${entry.second.score}）`,
                ),
                h('span', { style: label }, '点了就记住，下次更准'),
              )
            : null,
        );

      const speakersPanel = settings
        ? h(
            'div',
            { style: panel },
            h(
              'div',
              { style: { ...row, justifyContent: 'space-between' } },
              h('strong', { style: { fontSize: 13 } }, '已识别人声'),
              h(
                'label',
                { style: { ...row, ...label, cursor: 'pointer' } },
                h('input', {
                  type: 'checkbox',
                  checked: settings.toneAdapt !== false,
                  onChange: (event) => save({ toneAdapt: event.target.checked }),
                }),
                '让语气影响回话',
              ),
              h('span', { style: label }, `声纹库 ${speakers.length} 人`),
            ),
            h(
              'div',
              { style: row },
              h('input', {
                style: { ...field, flex: 1, minWidth: 140 },
                placeholder: '录一个声音：先写下名字',
                value: spkName,
                onChange: (event) => setSpkName(event.target.value),
              }),
              h(
                'button',
                { style: primary, disabled: spkBusy === 'enroll' || !spkName.trim(), onClick: enrollSpeaker },
                spkBusy === 'enroll' ? '在录 8 秒…' : '录 8 秒存声纹',
              ),
            ),
            speakers.length > 0
              ? h(
                  'div',
                  { style: row },
                  speakers.map((speaker) =>
                    h(
                      'span',
                      { key: speaker.id, style: chip },
                      `${speaker.name} · ${speaker.samples}`,
                      h(
                        'button',
                        {
                          style: {
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--dsw-alias-state-error-primary)',
                            cursor: 'pointer',
                            padding: '0 0 0 6px',
                            fontSize: 12,
                          },
                          onClick: () => dropSpeaker(speaker.id),
                        },
                        '×',
                      ),
                    ),
                  ),
                )
              : h('span', { style: label }, '还没有人。录 8 秒，写上名字，就是一份底。'),
            recognitions.length > 0
              ? h('div', { style: { display: 'grid', gap: 6, maxHeight: 220, overflow: 'auto' } },
                  recognitions.slice(0, 6).map((entry, index) => speakerRow(entry, index)))
              : h('span', { style: label }, '最近没有说话记录。'),
          )
        : null;

      const changelogPanel = settings
        ? h(
            'div',
            { style: panel },
            h(
              'div',
              { style: { ...row, justifyContent: 'space-between' } },
              h('strong', { style: { fontSize: 13 } }, '更新说明'),
              h(
                'button',
                { style: button, onClick: openChangelog },
                showChangelog ? '收起' : '展开',
              ),
            ),
            h('span', { style: label }, '反馈、提问、报 bug：QQ 群 528109591'),
            showChangelog
              ? h(
                  'pre',
                  {
                    style: {
                      whiteSpace: 'pre-wrap',
                      fontSize: 12,
                      margin: 0,
                      maxHeight: 260,
                      overflow: 'auto',
                      color: 'var(--dsw-alias-label-secondary)',
                    },
                  },
                  changelog || '读取中…',
                )
              : null,
          )
        : null;

      const version = h(
        'div',
        { style: { display: 'grid', gap: 4 } },
        error
          ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error)
          : null,
      );

      return h(
        'div',
        {
          style: full
            ? {
                display: 'grid',
                gap: 14,
                alignContent: 'start',
                padding: '20px 22px',
                height: '100%',
                overflow: 'auto',
                boxSizing: 'border-box',
                color: 'var(--dsw-alias-label-primary)',
                fontSize: 13,
              }
            : {
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: 12,
                background: 'var(--dsw-alias-bg-layer-2)',
                padding: 14,
                display: 'grid',
                gap: 12,
                color: 'var(--dsw-alias-label-primary)',
                fontSize: 13,
              },
        },
        header,
        statusRow,
        sessionRow,
        h(
          'div',
          {
            style: {
              display: 'grid',
              gap: 12,
              gridTemplateColumns: full ? 'repeat(auto-fit, minmax(320px, 1fr))' : '1fr',
            },
          },
          hearPanel,
          speakPanel,
        ),
        clonePanel,
        cloudPanel,
        speakersPanel,
        changelogPanel,
        version,
      );
    }

    /** 侧边栏图标：圆角方块里一个「听」字，不依赖图片。 */
    function Icon({ size = 20 }) {
      const s = Number(size) || 20;
      return h(
        'div',
        {
          style: {
            width: s,
            height: s,
            borderRadius: Math.round(s * 0.3),
            border: '1.5px solid var(--dsw-alias-brand-primary)',
            background: 'transparent',
            color: 'var(--dsw-alias-brand-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: Math.max(10, Math.round(s * 0.5)),
            lineHeight: 1,
            boxSizing: 'border-box',
          },
        },
        '听',
      );
    }

    /**
     * 兜底：渲染里出任何错，至少把原因写在页面上，别只给一块白。
     */
    class Boundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: '' };
      }

      static getDerivedStateFromError(error) {
        return { error: String(error?.message ?? error) };
      }

      render() {
        if (this.state.error) {
          return h(
            'div',
            {
              style: {
                padding: 16,
                fontSize: 12,
                color: 'var(--dsw-alias-state-error-primary)',
                whiteSpace: 'pre-wrap',
              },
            },
            `听与说界面出错了：${this.state.error}`,
          );
        }
        return this.props.children;
      }
    }

    function safe(what, fn) {
      try {
        fn();
      } catch (failure) {
        console.warn(`[dsh-listen-speak] ${what} 注册失败`, failure);
      }
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots;
        if (!slots) return;

        safe('sidebar.panellist', () =>
          slots.inject('sidebar.panellist', () =>
            slots.register({ name: 'sidebar.panellist', id: ID, order: 7, label: '听与说' }, () =>
              h(Icon),
            ),
          ),
        );

        safe('main', () =>
          slots.inject('main', () =>
            slots.register({ name: 'main', key: ID }, () =>
              h(Boundary, null, h(Studio, { variant: 'page' })),
            ),
          ),
        );

        safe('plugins.bundle.config', () =>
          slots.inject('plugins.bundle.config', () =>
            slots.register({ name: 'plugins.bundle.config', key: PACKAGE_NAME }, (props) =>
              h(Boundary, null, h(Studio, props)),
            ),
          ),
        );
      },
    };
  },
});
