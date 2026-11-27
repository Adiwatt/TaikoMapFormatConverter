/** Decode both strictly; BOM wins, otherwise compare readable header text. */
export function detectTjaEncoding(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return 'utf-8';
  const choices = [];
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      const headers = text
        .split(/\r?\n/)
        .filter((line) =>
          /^(TITLE|SUBTITLE|WAVE|ARTIST|MAKER):/i.test(line.trim()),
        )
        .join('\n');
      const score = [...headers].reduce(
        (sum, char) =>
          sum +
          (/\p{Letter}/u.test(char)
            ? /[\uff61-\uff9f]/u.test(char)
              ? 1
              : 2
            : 0) -
          (/[\u0000-\u0008\u007f-\u009f\ue000-\uf8ff]/u.test(char) ? 12 : 0),
        0,
      );
      choices.push({ encoding, text, score });
    } catch {
      /* Invalid byte sequences are never displayed as replacement text. */
    }
  }
  if (choices.length === 2 && choices[0].text === choices[1].text)
    return 'utf-8';
  const unicode = choices.find((choice) => choice.encoding === 'utf-8');
  if (
    unicode &&
    /[\u3040-\u30ff\u3400-\u9fff]/u.test(unicode.text) &&
    !/[\u007f-\u009f\ue000-\uf8ff]/u.test(unicode.text)
  )
    return 'utf-8';
  return choices.sort((a, b) => b.score - a.score)[0]?.encoding;
}
/** Layout edits add only ASCII. Reuse original encoded lines to preserve Shift-JIS. */
export function encodeEditedTja(text, original, encoding) {
  if (encoding === 'utf-8') {
    const bytes = new TextEncoder().encode(text);
    if (original[0] !== 0xef || original[1] !== 0xbb || original[2] !== 0xbf)
      return bytes;
    const result = new Uint8Array(bytes.length + 3);
    result.set([0xef, 0xbb, 0xbf]);
    result.set(bytes, 3);
    return result;
  }
  const lines = new Map();
  const decoder = new TextDecoder('shift_jis', { fatal: true });
  let start = 0;
  for (let i = 0; i <= original.length; i++)
    if (i === original.length || original[i] === 10) {
      const line = original.subarray(start, i);
      lines.set(decoder.decode(line), line);
      start = i + 1;
    }
  let characters;
  const parts = text.split('\n').map((line) => {
    const existing = lines.get(line);
    if (existing) return existing;
    if (/[^\x00-\x7f]/.test(line)) {
      if (!characters) {
        characters = new Map();
        for (let i = 0; i < original.length; i++) {
          const byte = original[i];
          if (byte < 128) continue;
          const size =
            (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc)
              ? 2
              : 1;
          const raw = original.subarray(i, i + size);
          characters.set(decoder.decode(raw), raw);
          i += size - 1;
        }
      }
      const raw = [...line].map((char) =>
        char.charCodeAt(0) < 128
          ? new Uint8Array([char.charCodeAt(0)])
          : characters.get(char),
      );
      if (raw.some((part) => !part)) throw new Error('无法保留文本编码。');
      const result = new Uint8Array(
        raw.reduce((sum, part) => sum + part.length, 0),
      );
      let offset = 0;
      for (const part of raw) {
        result.set(part, offset);
        offset += part.length;
      }
      return result;
    }
    return new TextEncoder().encode(line);
  });
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0) + parts.length - 1,
  );
  let offset = 0;
  parts.forEach((part, i) => {
    result.set(part, offset);
    offset += part.length;
    if (i < parts.length - 1) result[offset++] = 10;
  });
  return result;
}
