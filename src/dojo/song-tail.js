export const RANK_SONG_TAIL_MEASURES = 4;
/** Appended empty measures inherit the source's final BPM and time signature. */
export function rankSongTailSeconds(source) {
  let bpm = Number(source.document.headers.BPM);
  let signature = [4, 4];
  for (const event of source.document.courses[0].events) {
    if (event.command === 'BPMCHANGE') bpm = event.value;
    if (event.command === 'MEASURE') signature = event.value;
  }
  return (
    (RANK_SONG_TAIL_MEASURES * 4 * signature[0] * 60) / (signature[1] * bpm)
  );
}
