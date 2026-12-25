import { MEDLEY_SAMPLE_RATE } from './medley.js';
import { UPLOAD_LIMITS } from '../formats/file-types.js';
import { decodeWav } from './wav.js';

export function isVorbis(bytes) {
  const start = 27 + bytes[26];
  return (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53 &&
    bytes[start] === 1 &&
    String.fromCharCode(...bytes.slice(start + 1, start + 7)) === 'vorbis'
  );
}

export async function decodeAudio(asset) {
  const Context =
    globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  let decoded;
  const { bytes, path } = asset;
  if (Context) {
    try {
      const context = new Context(2, 1, MEDLEY_SAMPLE_RATE);
      decoded = await context.decodeAudioData(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      );
    } catch {
      // PCM fallback also covers codecs unavailable in the browser build.
    }
  }
  decoded ??= decodeWav(bytes, MEDLEY_SAMPLE_RATE, UPLOAD_LIMITS.audioSeconds);
  if (!decoded) throw new Error(`无法解码音源 ${path}。可尝试使用 PCM WAV。`);
  if (!decoded.length || decoded.duration > UPLOAD_LIMITS.audioSeconds) {
    throw new Error(`音源 ${asset.path} 的时长须在 8 分钟内。`);
  }
  return decoded;
}

export async function encodeOgg(buffers, placements, totalSamples) {
  const channels = buffers.map((buffer) => {
    const left = buffer.getChannelData(0).slice();
    const right =
      buffer.numberOfChannels === 1 ? left : buffer.getChannelData(1).slice();
    return { left, right };
  });
  const transfer = channels.flatMap(({ left, right }) =>
    left === right ? [left.buffer] : [left.buffer, right.buffer],
  );
  const url = new URL('./encode.worker.js', import.meta.url);
  // The offline build embeds a self-contained classic worker in a blob URL.
  const embedded = String(url).startsWith('blob:');
  let worker;
  try {
    worker = new Worker(url, { type: embedded ? 'classic' : 'module' });
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) =>
        data.error ? reject(new Error(data.error)) : resolve(data.bytes);
      worker.onerror = () => reject(new Error('无法启动 Ogg 音频编码。'));
      worker.onmessageerror = () =>
        reject(new Error('无法读取 Ogg 编码结果。'));
      worker.postMessage(
        { channels, placements, totalSamples, sampleRate: MEDLEY_SAMPLE_RATE },
        transfer,
      );
    });
  } finally {
    worker?.terminate();
    if (embedded) URL.revokeObjectURL(url);
  }
}
