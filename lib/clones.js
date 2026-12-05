/**
 * 克隆音色的存档。
 *
 * 一份参考录音 + 它逐字的文字稿 = 一个音色。文件放
 * ~/.dsh-listen-speak/voices/<id>.wav，索引写同目录的 index.json。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function cloneDir(settingsFile) {
  return join(dirname(settingsFile), 'voices');
}

function indexPath(settingsFile) {
  return join(cloneDir(settingsFile), 'index.json');
}

export function listClones(settingsFile) {
  try {
    const parsed = JSON.parse(readFileSync(indexPath(settingsFile), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
      .map((item) => ({
        id: item.id,
        name: item.name,
        text: String(item.text ?? ''),
        wav: join(cloneDir(settingsFile), `${item.id}.wav`),
        createdAt: item.createdAt || '',
      }))
      .filter((item) => existsSync(item.wav));
  } catch {
    return [];
  }
}

function writeIndex(settingsFile, items) {
  mkdirSync(cloneDir(settingsFile), { recursive: true });
  writeFileSync(
    indexPath(settingsFile),
    `${JSON.stringify(
      items.map(({ id, name, text, createdAt }) => ({ id, name, text, createdAt })),
      null,
      2,
    )}\n`,
    'utf8',
  );
}

/**
 * 存一个克隆音色：把参考音频拷进 voices/，写一条索引。
 * @param {string} settingsFile
 * @param {{name: string, text: string, wavPath: string}} input
 */
export function addClone(settingsFile, input) {
  const name = String(input.name || '').trim();
  const text = String(input.text || '').trim();
  if (!name) throw new Error('给这个音色起个名字。');
  if (!text) throw new Error('参考录音的文字稿是空的——克隆要靠它对齐，一个字都不能少。');
  if (!input.wavPath || !existsSync(input.wavPath)) throw new Error('找不到参考录音文件。');

  const id = `v${Date.now().toString(36)}`;
  mkdirSync(cloneDir(settingsFile), { recursive: true });
  const target = join(cloneDir(settingsFile), `${id}.wav`);
  copyFileSync(input.wavPath, target);

  const items = listClones(settingsFile);
  items.push({ id, name, text, wav: target, createdAt: new Date().toISOString() });
  writeIndex(settingsFile, items);
  return { id, name, wav: target };
}

export function removeClone(settingsFile, id) {
  const items = listClones(settingsFile);
  const target = items.find((item) => item.id === id);
  if (!target) throw new Error('没有这个音色。');
  try {
    unlinkSync(target.wav);
  } catch {
    /* 文件已经不在了 */
  }
  writeIndex(
    settingsFile,
    items.filter((item) => item.id !== id),
  );
  return { removed: id };
}

/** 录参考音的地方。 */
export function inboxDir(settingsFile) {
  return join(cloneDir(settingsFile), 'inbox');
}
