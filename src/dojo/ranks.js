export const DOJO_RANKS = [
  ['kyu-5', '五級'],
  ['kyu-4', '四級'],
  ['kyu-3', '三級'],
  ['kyu-2', '二級'],
  ['kyu-1', '一級'],
  ['dan-1', '初段'],
  ['dan-2', '二段'],
  ['dan-3', '三段'],
  ['dan-4', '四段'],
  ['dan-5', '五段'],
  ['dan-6', '六段'],
  ['dan-7', '七段'],
  ['dan-8', '八段'],
  ['dan-9', '九段'],
  ['dan-10', '十段'],
  ['kuroto', '玄人'],
  ['meijin', '名人'],
  ['chojin', '超人'],
  ['tatsujin', '達人'],
].map(([id, label], index) => ({ id, label, ordinal: index + 1 }));
export function rankTick(rank) {
  if (rank.ordinal <= 5) return 0;
  if (rank.ordinal <= 10) return 2;
  if (rank.ordinal <= 15) return 1;
  return rank.id === 'tatsujin' ? 4 : 3;
}
