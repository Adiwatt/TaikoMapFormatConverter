// Use PCM WAV when the browser does not expose a decoder.
export function decodeWav(bytes, outputRate, maxDuration) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length < 12 ||
    view.getUint32(0) !== 0x52494646 ||
    view.getUint32(8) !== 0x57415645
  )
    return null;
  const end = Math.min(view.getUint32(4, true) + 8, bytes.length);
  let format;
  let data;
  for (let offset = 12; offset + 8 <= end;) {
    const id = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > end) return null;
    if (id === 0x666d7420 && size >= 16) {
      format = {
        kind: view.getUint16(start, true),
        channels: view.getUint16(start + 2, true),
        sampleRate: view.getUint32(start + 4, true),
        block: view.getUint16(start + 12, true),
        bits: view.getUint16(start + 14, true),
      };
    } else if (id === 0x64617461) {
      data = { start, size };
    }
    offset = start + size + (size & 1);
  }
  if (!format || !data) return null;
  const { kind, channels, sampleRate, block, bits } = format;
  const size = bits / 8;
  if (
    !(
      channels >= 1 &&
      channels <= 32 &&
      sampleRate >= 1000 &&
      sampleRate <= 384000
    ) ||
    block !== channels * size
  )
    return null;
  const frames = Math.floor(data.size / block);
  if (!frames || frames / sampleRate > maxDuration) return null;
  const readers = {
    8: (offset) => (view.getUint8(offset) - 128) / 128,
    16: (offset) => view.getInt16(offset, true) / 32768,
    24: (offset) =>
      ((view.getUint8(offset) << 8) |
        (view.getUint8(offset + 1) << 16) |
        (view.getInt8(offset + 2) << 24)) /
      2147483648,
    32: (offset) => view.getInt32(offset, true) / 2147483648,
  };
  const read =
    kind === 1
      ? readers[bits]
      : kind === 3 && bits === 32
        ? (offset) => view.getFloat32(offset, true)
        : kind === 3 && bits === 64
          ? (offset) => view.getFloat64(offset, true)
          : null;
  if (!read) return null;
  const length = Math.round((frames * outputRate) / sampleRate);
  const numberOfChannels = Math.min(2, channels);
  const pcm = Array.from(
    { length: numberOfChannels },
    () => new Float32Array(length),
  );
  for (let channel = 0; channel < pcm.length; channel++) {
    const base = data.start + channel * size;
    for (let index = 0; index < length; index++) {
      const source = (index * sampleRate) / outputRate;
      const frame = Math.min(frames - 1, Math.floor(source));
      const next = Math.min(frame + 1, frames - 1);
      const a = read(base + frame * block);
      const b = read(base + next * block);
      const value = a + (b - a) * (source - frame);
      pcm[channel][index] = Number.isFinite(value)
        ? Math.max(-1, Math.min(1, value))
        : 0;
    }
  }
  return {
    length,
    duration: length / outputRate,
    numberOfChannels,
    getChannelData: (channel) => pcm[channel],
  };
}
