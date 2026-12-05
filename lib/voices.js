/**
 * 音色表。
 *
 * Breeze 是「用一句话描述声音」的模型，所以每个预设就是一段 instruction，
 * 不用换模型就能换人。Windows 那边的音色是系统装了几个就用几个。
 */
export const BREEZE_VOICES = [
  {
    id: 'gentle',
    label: '温柔',
    style: '一位声音清亮、语气温柔的年轻女性，语速偏慢，声音有点低。',
  },
  {
    id: 'bright',
    label: '清亮',
    style: '一位年轻女性，声音清亮干脆，语速正常，带一点笑意。',
  },
  {
    id: 'low',
    label: '低沉',
    style: '一位成熟女性，声音偏低、语速慢，带一点沙。',
  },
  {
    id: 'news',
    label: '播音',
    style: '一位新闻播音员，普通话标准，吐字清楚，语速平稳。',
  },
  {
    id: 'lively',
    label: '活泼',
    style: '一位活泼的年轻女性，语气轻快，尾音上扬，像在聊天。',
  },
];

export function breezeVoice(id) {
  return BREEZE_VOICES.find((voice) => voice.id === id);
}

/**
 * 把「引擎 + 音色 id + 自定义语气」收成一个具体的合成请求。
 * @param {{engine: string, voiceId?: string, style?: string, systemVoices?: string[], fallbackSystemVoice?: string, fallbackStyle?: string}} input
 */
export function resolveVoice(input) {
  const engine = input.engine === 'system' ? 'system' : 'breeze';
  if (engine === 'system') {
    const installed = Array.isArray(input.systemVoices) ? input.systemVoices : [];
    const picked =
      input.voiceId && installed.includes(input.voiceId)
        ? input.voiceId
        : installed.find((name) => /huihui|yaoyao|chinese/i.test(name)) ||
          input.fallbackSystemVoice ||
          '';
    return { engine, voice: picked, style: undefined };
  }

  const preset = breezeVoice(input.voiceId);
  const style = input.style?.trim()
    ? input.style.trim()
    : preset
      ? preset.style
      : input.fallbackStyle || BREEZE_VOICES[0].style;
  return { engine, voice: preset?.id ?? 'custom', style };
}
