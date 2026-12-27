import { endsInGogo, normalizeChart } from '../tja/normalize.js';
import { validateConditions } from './conditions.js';
import { RANK_SONG_TAIL_MEASURES } from './song-tail.js';
const CONDITION_TYPES = {
  perfect: 'Great',
  good: 'Good',
  bad: 'Miss',
  roll: 'Roll',
  hit: 'Hit',
  score: 'Score',
};
/** Serialize the user's working 九段 contract, with independent song charts. */
export function generateTaikonautsRank(rank, sources, raw) {
  const config = validateConditions(raw);
  if (sources.length !== 3) throw Error('段位需要三首确定修订。');
  const charts = sources.map((source, index) => {
    const document = source.document;
    if (document.courses.length !== 1)
      throw Error('段位源谱面必须只包含所选难度。');
    if (/[\r\n]/.test(source.title) || source.title.includes('//'))
      throw Error('曲名包含目标格式无法安全表达的字符。');
    const course = document.courses[0];
    const difficulty = ['Easy', 'Normal', 'Hard', 'Oni', 'Edit'].indexOf(
      course.difficulty,
    );
    if (difficulty < 0) throw Error('谱面难度无效。');
    // Empty score hints are accepted on upload, but are not numeric TJA values.
    // Omit them so the target supplies its defaults; preserve explicit zeroes.
    const headers = Object.fromEntries(
      Object.entries(course.headers).filter(
        ([key, value]) =>
          !['SCOREINIT', 'SCOREDIFF'].includes(key) || value.trim() !== '',
      ),
    );
    const text = normalizeChart(
      {
        ...document,
        headers: { ...document.headers, TITLE: source.title },
        courses: [
          { ...course, headers: { ...headers, COURSE: course.difficulty } },
        ],
      },
      course.difficulty,
      `${source.audioVersionId}.ogg`,
    ).replace(
      /^\s*#END\s*(?:\/\/.*)?$/im,
      [
        ...(endsInGogo(course) ? ['#GOGOEND'] : []),
        ...Array(RANK_SONG_TAIL_MEASURES).fill(','),
        '#END',
      ].join('\n'),
    );
    return {
      path: `${index + 1}.tja`,
      text,
      difficulty,
      genre: document.headers.GENRE ?? '',
      branchLock: 'None',
      isHidden: false,
    };
  });
  const gauge = config.conditions.find((item) => item.metric === 'gauge');
  const dan = {
    title: rank.label,
    danIndex: rank.ordinal - 1,
    danPlatePath: rank.custom ? '' : 'Dan_plate.png',
    danPanelSidePath: '',
    danTitlePlatePath: '',
    danMiniPlatePath: '',
    danMiniPlateText: rank.custom ? '' : rank.label,
    danSongs: charts.map(
      ({ path, difficulty, genre, branchLock, isHidden }) => ({
        path,
        difficulty,
        genre,
        branchLock,
        isHidden,
      }),
    ),
    // Zero thresholds leave the gauge unrestricted when it was not selected.
    conditionGauge: {
      red: gauge?.values[0] ?? 0,
      gold: gauge?.goldValues[0] ?? 0,
    },
    conditions: config.conditions.flatMap((condition) => {
      if (condition.metric === 'gauge') return [];
      const thresholds = condition.values.map((value, index) => ({
        // Official Good/Miss comparisons are strict <, just like OpenTaiko.
        red: value + (condition.direction === 'lte' ? 1 : 0),
        gold:
          condition.goldValues[index] + (condition.direction === 'lte' ? 1 : 0),
      }));
      return [
        {
          type: CONDITION_TYPES[condition.metric],
          // The working sample uses an array even for a whole-course condition.
          threshold: thresholds,
        },
      ];
    }),
  };
  return { dan, charts };
}
