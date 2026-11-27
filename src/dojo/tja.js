import { rankTick } from './ranks.js';
import { RANK_SONG_TAIL_MEASURES } from './song-tail.js';
import { RANK_METRICS, validateConditions } from './conditions.js';
import { courseBody, endsInGogo } from '../tja/normalize.js';
function field(value) {
  if (/[\r\n\\]/.test(value) || value.includes('//'))
    throw Error('曲名包含目标格式无法安全表达的字符。');
  return value.replace(/,/g, '\\,');
}
export function generateRank(rank, sources, raw, target = 'opentaiko') {
  const config = validateConditions(raw);
  // TNDE 4.1's bundled charts demonstrate EXAM1..4, including per-song EXAM4.
  if (target === 'tnde' && config.conditions.length > 4)
    throw Error('TNDE 下载支持最多四项合格条件。');
  if (sources.length !== 3) throw Error('段位需要三首确定修订。');
  const modes = sources.map((s) => s.document.headers.SCOREMODE ?? '2');
  const volumes = sources.map((s) => s.document.headers.SONGVOL ?? '100');
  const seVolumes = sources.map((s) => s.document.headers.SEVOL ?? '100');
  if (
    [modes, volumes, seVolumes].some(
      (values) => new Set(values.map(Number)).size !== 1,
    )
  )
    throw Error('该格式要求三曲的 SCOREMODE、SONGVOL、SEVOL 一致。');
  const balloons = sources.flatMap((s) =>
    (s.document.courses[0].headers.BALLOON ?? '').split(',').filter(Boolean),
  );
  const exam = (c, index, song = 0) => {
    // OpenTaiko Less uses strict <. Product <= N therefore becomes < N+1.
    const position = c.scope === 'each' ? song : 0;
    const adjustment = c.direction === 'lte' ? 1 : 0;
    const value = c.values[position] + adjustment;
    const goldValue = c.goldValues[position] + adjustment;
    return `EXAM${index + 1}:${RANK_METRICS[c.metric].code},${value},${goldValue},${c.direction === 'lte' ? 'l' : 'm'}`;
  };
  const lines = [
    // Dan menus render TITLE vertically (OpenTaiko also keeps only two chars).
    // Keep the grade here; the collection name belongs in the subtitle.
    `TITLE:${field(rank.label)}`,
    `BPM:${sources[0].document.headers.BPM}`,
    `WAVE:${sources[0].audioVersionId}.ogg`,
    'OFFSET:0',
    'GENRE:段位道場',
    `DANTICK:${rankTick(rank)}`,
    `SCOREMODE:${modes[0]}`,
    `SONGVOL:${volumes[0]}`,
    `SEVOL:${seVolumes[0]}`,
    target === 'tnde' ? 'COURSE:6' : 'COURSE:Dan',
    'LEVEL:10',
    ...(balloons.length ? [`BALLOON:${balloons.join(',')}`] : []),
    ...config.conditions.flatMap((c, i) =>
      c.scope === 'total' ? [exam(c, i)] : [],
    ),
    '#START',
  ];
  sources.forEach((s, song) => {
    const doc = s.document,
      course = doc.courses[0];
    if (doc.courses.length !== 1) throw Error('段位源谱面必须只包含所选难度。');
    const difficulty = ['Easy', 'Normal', 'Hard', 'Oni', 'Edit'].indexOf(
      course.difficulty,
    );
    lines.push(
      // Legacy NEXTSONG parses both scoring fields as integers before adding
      // the song to its list. Empty fields can leave the Dan menu with no songs.
      // Use the legacy parser's ordinary 300/120 defaults only for TNDE;
      // OpenTaiko accepts missing fields and uses its own automatic scoring.
      // TNDE 4.1 parses index 6 with strConvertCourse and index 7 as an integer
      // level. OpenTaiko uses the opposite order; do not share these fields.
      `#NEXTSONG ${[
        field(s.title),
        field(doc.headers.SUBTITLE ?? ''),
        field(doc.headers.GENRE ?? ''),
        `${s.audioVersionId}.ogg`,
        course.headers.SCOREINIT || (target === 'tnde' ? '300' : ''),
        course.headers.SCOREDIFF || (target === 'tnde' ? '120' : ''),
        ...(target === 'tnde'
          ? [difficulty, course.level]
          : [course.level, difficulty]),
      ].join(',')}`,
      `#BPMCHANGE ${doc.headers.BPM}`,
      '#MEASURE 4/4',
      '#SCROLL 1',
      '#BARLINEON',
      // NEXTSONG creates its own music event. Shift notes only, leaving that event
      // untouched: source note time = elapsed - OFFSET. Never copy global OFFSET.
      `#DELAY ${-Number(doc.headers.OFFSET)}`,
      ...config.conditions.flatMap((c, i) =>
        c.scope === 'each' ? [exam(c, i, song)] : [],
      ),
      ...courseBody(doc.text),
      ...(endsInGogo(course) ? ['#GOGOEND'] : []),
      ...Array(RANK_SONG_TAIL_MEASURES).fill(','),
    );
  });
  lines.push('#END');
  return { tja: `${lines.join('\n')}\n`, scoringMode: modes[0] };
}
