import { createOggEncoder } from '../../vendor/ogg.js';

self.addEventListener(
  'message',
  async ({ data }) => {
    try {
      const { channels, placements, totalSamples, sampleRate } = data;
      const encoder = await createOggEncoder();
      encoder.configure({ channels: 2, sampleRate, vbrQuality: 5 });
      const chunks = [];
      const add = (bytes) => {
        if (bytes.length) chunks.push(bytes.slice());
      };
      const block = 1 << 16;
      const zeros = new Float32Array(block);
      const scaled = [new Float32Array(block), new Float32Array(block)];
      function silence(samples) {
        for (let remaining = samples; remaining > 0; remaining -= block) {
          const part = zeros.subarray(0, Math.min(block, remaining));
          add(encoder.encode([part, part]));
        }
      }
      let cursor = 0;
      for (const { index, start, gain } of placements) {
        const { left, right } = channels[index];
        if (start < cursor || start + left.length > totalSamples)
          throw new Error('段位音源无法对齐。');
        silence(start - cursor);
        for (let offset = 0; offset < left.length; offset += block) {
          const end = Math.min(left.length, offset + block);
          const input = [
            left.subarray(offset, end),
            right.subarray(offset, end),
          ];
          const frames =
            gain === 1
              ? input
              : input.map((part, channel) => {
                  const output = scaled[channel].subarray(0, part.length);
                  for (let i = 0; i < part.length; i++) {
                    output[i] = Math.max(-1, Math.min(1, part[i] * gain));
                  }
                  return output;
                });
          add(encoder.encode(frames));
        }
        cursor = start + left.length;
      }
      silence(totalSamples - cursor);
      add(encoder.finalize());
      const bytes = new Uint8Array(
        chunks.reduce((sum, part) => sum + part.length, 0),
      );
      let offset = 0;
      for (const part of chunks) {
        bytes.set(part, offset);
        offset += part.length;
      }
      self.postMessage({ bytes }, [bytes.buffer]);
    } catch (error) {
      self.postMessage({ error: error.message || '音频编码失败。' });
    }
  },
  { once: true },
);
