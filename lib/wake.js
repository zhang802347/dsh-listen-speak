// 只接受完整呼唤，不用子串或任意编辑距离（「小鲸鱼游走了」不算）。
export const DEFAULT_WORDS = '小鲸、鲸鲸、鲸鱼娘、大肥鱼';
const clean = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
const aliases = new Map([
  ['小鲸', ['小京', '小晶', '小静', '小鯨', '笑惊']],
  ['鲸鲸', ['晶晶', '京京', '菁菁', '鯨鯨', '清清']],
  ['鲸鱼娘', ['鲸鱼酿', '金鱼娘', '鯨魚娘']],
  ['大肥鱼', ['大飞鱼', '大肥魚']],
]);

export function parseWords(value) {
  return [...new Set(String(value ?? '').split(/[,，、;；\n]/).map(clean))]
    .filter(word => /^[\p{L}\p{N}]{2,16}$/u.test(word) && !hangup(word)).slice(0, 16);
}

export function hangup(text) {
  return /^(停|停下|停一下|停吧|别说了|不说了|挂断|挂斷|结束|結束|再见|再見)$/.test(clean(text));
}

export function matchWake(text, words = DEFAULT_WORDS) {
  const line = clean(text);
  return parseWords(words).some(word => [word, ...(aliases.get(word) ?? [])].some(name =>
    [line, line.replace(/^(嘿|喂|你好|嗨)/, '')].some(s =>
      s === name || s === name + name || s === name + '在吗' || s === name + '在嗎')));
}
