/**
 * 认人：声纹库 + 相似度。
 *
 * 每个声音存几条向量（最多 5 条），匹配时取跟库里的最高分；
 * 和第一名差不到 margin，就算「像两个人」，让面板问一句再强化。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MAX_SAMPLES = 5;

export function speakersFile(settingsFile) {
  return join(dirname(settingsFile), 'speakers.json');
}

function readStore(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const speakers = Array.isArray(parsed?.speakers) ? parsed.speakers : [];
    return speakers.filter(
      (item) => item && typeof item.id === 'string' && Array.isArray(item.embeddings),
    );
  } catch {
    return [];
  }
}

function writeStore(file, speakers) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ speakers }, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

export function listSpeakers(settingsFile) {
  return readStore(speakersFile(settingsFile)).map((item) => ({
    id: item.id,
    name: item.name,
    samples: item.embeddings.length,
    createdAt: item.createdAt || '',
  }));
}

export function addSpeaker(settingsFile, { name, embedding }) {
  const clean = String(name || '').trim();
  if (!clean) throw new Error('给这个人起个名字。');
  if (!Array.isArray(embedding) || embedding.length < 32) throw new Error('声纹向量不对。');

  const file = speakersFile(settingsFile);
  const speakers = readStore(file);
  const id = `p${Date.now().toString(36)}`;
  speakers.push({
    id,
    name: clean,
    embeddings: [embedding],
    createdAt: new Date().toISOString(),
  });
  writeStore(file, speakers);
  return { id, name: clean };
}

export function reinforceSpeaker(settingsFile, id, embedding) {
  const file = speakersFile(settingsFile);
  const speakers = readStore(file);
  const target = speakers.find((item) => item.id === id);
  if (!target) throw new Error('没有这个人。');
  target.embeddings.push(embedding);
  if (target.embeddings.length > MAX_SAMPLES) {
    target.embeddings.splice(0, target.embeddings.length - MAX_SAMPLES);
  }
  writeStore(file, speakers);
  return { id, name: target.name, samples: target.embeddings.length };
}

export function removeSpeaker(settingsFile, id) {
  const file = speakersFile(settingsFile);
  const speakers = readStore(file);
  const next = speakers.filter((item) => item.id !== id);
  writeStore(file, next);
  return { removed: id };
}

export function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    dot += a[index] * b[index];
    na += a[index] * a[index];
    nb += b[index] * b[index];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

/**
 * 认这是谁。
 * @param {number[][]} embedding
 * @param {{accept?: number, margin?: number}} options
 */
export function matchSpeaker(settingsFile, embedding, options = {}) {
  const accept = options.accept ?? 0.5;
  const margin = options.margin ?? 0.06;
  const speakers = readStore(speakersFile(settingsFile));
  if (speakers.length === 0) return { best: null, second: null, ambiguous: false, none: true };

  const scored = speakers
    .map((speaker) => {
      const score = Math.max(...speaker.embeddings.map((item) => cosine(item, embedding)));
      return { id: speaker.id, name: speaker.name, score: Math.round(score * 1000) / 1000 };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0] ?? null;
  const second = scored[1] ?? null;
  const close = Boolean(best && second && best.score >= accept && best.score - second.score < margin);
  return {
    best,
    second,
    ambiguous: close,
    none: !best || best.score < accept,
    margin: best && second ? Math.round((best.score - second.score) * 1000) / 1000 : null,
  };
}

/** 调试用：库里有没有东西。 */
export function speakersExist(settingsFile) {
  return existsSync(speakersFile(settingsFile));
}
