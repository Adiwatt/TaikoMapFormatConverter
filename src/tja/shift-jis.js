let characters;
/**
 * Latin letters whose canonical decomposition does not yield a CP932 base
 * letter. Values must themselves be representable in Shift-JIS.
 */
const compatibilityFolds = {
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ħ: 'h',
  Ħ: 'H',
  ı: 'i',
  ł: 'l',
  Ł: 'L',
  ŋ: 'ng',
  Ŋ: 'NG',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'TH',
};
function buildTable() {
  const mapping = new Map();
  const decoder = new TextDecoder('shift_jis', { fatal: true });
  for (let first = 0; first <= 0xff; first++) {
    try {
      mapping.set(decoder.decode(Uint8Array.of(first)), [first]);
    } catch {
      /* Unassigned single byte or incomplete lead byte. */
    }
    if (!((first >= 0x81 && first <= 0x9f) || (first >= 0xe0 && first <= 0xfc)))
      continue;
    for (let second = 0x40; second <= 0xfc; second++) {
      if (second === 0x7f) continue;
      try {
        const char = decoder.decode(Uint8Array.of(first, second));
        if (!mapping.has(char)) mapping.set(char, [first, second]);
      } catch {
        /* Unassigned double-byte sequence. */
      }
    }
  }
  return mapping;
}
/** Fold one unmappable character to a Shift-JIS compatible replacement string. */
function foldCharacter(char) {
  const special = compatibilityFolds[char];
  if (special !== undefined) return special;
  const decomposed = char.normalize('NFKD').replace(/\p{M}/gu, '');
  return decomposed && decomposed !== char ? decomposed : undefined;
}
function encodeSequence(value, mapping) {
  const bytes = [];
  for (const char of value) {
    const found = mapping.get(char);
    if (!found) return undefined;
    bytes.push(...found);
  }
  return bytes;
}
/**
 * Encode header/subtitle/artist text for the strict Shift-JIS writer. Only
 * characters with no CP932 representation are compatibility-folded (for
 * example `Fantôme` -> `Fantome`); note data and layout directives are ASCII
 * and never change. Anything still unmappable is rejected, never replaced.
 */
export function encodeShiftJisReport(text) {
  if (!characters) characters = buildTable();
  const bytes = [];
  const fallbacks = [];
  for (const char of text) {
    const direct = characters.get(char);
    if (direct) {
      bytes.push(...direct);
      continue;
    }
    const folded = foldCharacter(char);
    const replacement = folded ? encodeSequence(folded, characters) : undefined;
    if (!replacement) throw new Error('谱面含有 Shift-JIS 无法保存的字符。');
    fallbacks.push({ from: char, to: folded });
    bytes.push(...replacement);
  }
  return { bytes: new Uint8Array(bytes), fallbacks };
}
/** Encode using the same Shift-JIS/CP932 table as the strict TJA decoder. */
export function encodeShiftJis(text) {
  return encodeShiftJisReport(text).bytes;
}
