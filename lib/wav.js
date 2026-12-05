/** 把裸 PCM 包成 WAV，供播放器和其它工具读。 */

/**
 * @param {Buffer} pcm s16le 裸数据
 * @param {{sampleRate?: number, channels?: number}} options
 */
export function pcmToWav(pcm, { sampleRate = 24_000, channels = 1 } = {}) {
  const bytesPerSample = 2;
  const dataSize = pcm.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  header.writeUInt16LE(channels * bytesPerSample, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * 读 WAV 文件头算时长（秒）。
 *
 * 按块遍历，不假设 data 一定在 44 字节处——SAPI 写出来的文件常常还夹着
 * LIST/INFO 块。读不出来就返回 0，别瞎猜。
 * @param {Buffer} buffer
 */
export function wavDuration(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return 0;
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF') return 0;

  let channels = 1;
  let sampleRate = 0;
  let bits = 16;
  let dataSize = 0;
  let cursor = 12;

  while (cursor + 8 <= buffer.length) {
    const id = buffer.subarray(cursor, cursor + 4).toString('ascii');
    const size = buffer.readUInt32LE(cursor + 4);
    const body = cursor + 8;

    if (id === 'fmt ' && body + 16 <= buffer.length) {
      channels = buffer.readUInt16LE(body + 2) || 1;
      sampleRate = buffer.readUInt32LE(body + 4) || 0;
      bits = buffer.readUInt16LE(body + 14) || 16;
    } else if (id === 'data') {
      dataSize = Math.min(size, buffer.length - body);
      break;
    }

    cursor = body + size + (size % 2); // 块长度是偶数，多一个字节是填充
  }

  const bytesPerSecond = sampleRate * channels * (bits / 8);
  if (!bytesPerSecond || !dataSize) return 0;
  return Math.round((dataSize / bytesPerSecond) * 100) / 100;
}
