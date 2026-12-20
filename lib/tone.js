/**
 * 语气怎么用：把听出来的情绪翻成两样东西——
 *   1. 给对话模型的一句提示（它决定回什么、回多长）
 *   2. 念的时候的语速倍率（它决定声音的急缓）
 *
 * 只在听出明显情绪时才提示；平静就不打扰。
 */

/** 每种语气：给模型的话 + 语速倍率。 */
export const TONES = {
  angry: { hint: '这句带着火气。回短，别硬顶，先把事接下。', speed: 0.95 },
  sad: { hint: '这句声音低沉、难过。回软一点、短一点，别急着讲道理。', speed: 0.9 },
  happy: { hint: '这句轻快、带着笑。可以跟着松快一点。', speed: 1.05 },
  fearful: { hint: '这句带着怕。先稳住他，别绕。', speed: 0.92 },
  surprised: { hint: '这句有点吃惊。别绕弯子。', speed: 1.0 },
  disgusted: { hint: '这句嫌弃。干脆点。', speed: 1.0 },
  neutral: { hint: '', speed: 1.0 },
  other: { hint: '', speed: 1.0 },
  unknown: { hint: '', speed: 1.0 },
};

export function toneInfo(emotion) {
  const label = emotion?.label;
  return TONES[label] || { hint: '', speed: 1.0 };
}

/** 给这句话加一个语气头；认不出或平静就原样返回。 */
export function withToneHint(text, emotion) {
  const { hint } = toneInfo(emotion);
  if (!hint) return text;
  return `（语音听感：${hint}）${text}`;
}

export function toneSpeed(emotion) {
  if (!emotion?.label) return 1.0;
  return toneInfo(emotion).speed;
}
