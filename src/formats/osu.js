// Mapping references and fixed revisions are recorded in doc/submission-formats.md.
import { TJA_LIMITS } from '../tja/validate.js';
import { DIFFICULTY_LEVEL_LIMITS } from '../tja/difficulty.js';
import { convertMc, inferCourse } from './malody.js';
const fail = () => {
  throw new Error('Unsupported or invalid chart');
};
const number = (value) => {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n))
    return fail();
  return n;
};
const text = (value) =>
  String(value ?? '')
    .replace(/[\r\n\x00-\x1f]/g, ' ')
    .trim();
const decimal = (value) => String(Number(value.toFixed(9)));
function header(values, version, level) {
  const course = inferCourse(version);
  return Object.entries({
    ...values,
    COURSE: course,
    LEVEL: Math.max(
      1,
      Math.min(DIFFICULTY_LEVEL_LIMITS[course], Math.round(level)),
    ),
  })
    .map(([key, value]) => `${key}:${text(value)}`)
    .join('\n');
}
function signature(length) {
  if (Number.isInteger(length)) return `${length}/4`;
  for (let denominator = 1; denominator <= 64; denominator++) {
    const numerator = (length * denominator) / 4;
    if (
      Math.abs(numerator - Math.round(numerator)) < 1e-7 &&
      numerator >= 1 &&
      numerator <= 64
    )
      return `${Math.round(numerator)}/${denominator}`;
  }
  return fail();
}
/** Preserve commands inside measures. Choose the smallest grid that fits all events. */
function write(events, start, bpm) {
  if (!events.length || events.length > TJA_LIMITS.events) return fail();
  events.sort((a, b) => a.beat - b.beat);
  const end = events.at(-1).beat;
  if (start > events[0].beat || end - start > 20000) return fail();
  const lines = ['#START'];
  let writtenMeter = '4/4';
  let gogo = false;
  let cursor = start,
    index = 0,
    meter = 4,
    count = 0,
    symbols = 0;
  while (cursor <= end + 1e-8) {
    if (++count > TJA_LIMITS.measures) return fail();
    const meterEvent = events
      .slice(index)
      .find(
        (event) =>
          event.meter !== undefined && Math.abs(event.beat - cursor) < 1e-8,
      );
    if (meterEvent) meter = meterEvent.meter;
    if (meter <= 0 || meter > 64) return fail();
    let next = cursor + meter;
    const change = events
      .slice(index)
      .find(
        (event) =>
          event.meter && event.beat > cursor + 1e-8 && event.beat < next - 1e-8,
      );
    if (change) next = change.beat;
    const length = next - cursor;
    const actual = signature(length);
    if (actual !== writtenMeter) lines.push(`#MEASURE ${actual}`);
    writtenMeter = actual;
    const group = [];
    while (index < events.length && events[index].beat < next - 1e-8)
      group.push(events[index++]);
    // OSU timing is already quantized within 2ms. MC fractions are kept exactly.
    let divisions = 1;
    for (; divisions <= TJA_LIMITS.lineLength; divisions++) {
      if (
        group.every(
          (event) =>
            Math.abs(
              ((event.beat - cursor) / length) * divisions -
                Math.round(((event.beat - cursor) / length) * divisions),
            ) < 1e-6,
        )
      )
        break;
    }
    if (
      divisions > TJA_LIMITS.lineLength ||
      (symbols += divisions) > TJA_LIMITS.noteSymbols
    )
      return fail();
    const cells = new Map();
    for (const event of group) {
      const position = Math.round(((event.beat - cursor) / length) * divisions);
      cells.set(position, [...(cells.get(position) ?? []), event]);
    }
    let row = '';
    for (let position = 0; position < divisions; position++) {
      const cell = cells.get(position) ?? [];
      for (const event of cell)
        for (const command of event.commands ?? []) {
          if (command === '#GOGOSTART' || command === '#GOGOEND') {
            const nextGogo = command === '#GOGOSTART';
            if (nextGogo === gogo) continue;
            gogo = nextGogo;
          }
          if (row) {
            lines.push(row);
            row = '';
          }
          lines.push(command);
          if (command.startsWith('#BPMCHANGE '))
            bpm = number(command.slice(11));
        }
      const notes = cell.flatMap((event) => (event.note ? [event.note] : []));
      // The project's playable TJA subset cannot represent overlapping objects.
      if (notes.length > 1) return fail();
      row += notes[0] ?? '0';
    }
    lines.push(`${row},`);
    cursor = next;
  }
  if (bpm < 1) return fail();
  if (gogo) lines.push('#GOGOEND');
  lines.push('#END');
  return lines.join('\n');
}
export function convertOsu(input) {
  const format =
    /^\uFEFF?osu file format v(\d+)/.exec(input.trimStart()) ??
    /^osu file format v(\d+)/.exec(input.trimStart());
  if (!format) return fail();
  const sections = new Map();
  let section = '';
  for (const line of input.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('//')) continue;
    if (/^\[.+\]$/.test(value)) {
      section = value.slice(1, -1);
      sections.set(section, []);
    } else sections.get(section)?.push(value);
  }
  const fields = Object.fromEntries(
    ['General', 'Metadata', 'Difficulty'].flatMap((key) =>
      (sections.get(key) ?? []).map((line) => {
        const colon = line.indexOf(':');
        return [line.slice(0, colon), line.slice(colon + 1).trim()];
      }),
    ),
  );
  const mode = number(fields.Mode ?? 0);
  if (![0, 1, 2, 3].includes(mode)) return fail();
  let bpm = 120,
    scroll = 1,
    position = 0,
    lastTime = 0;
  const points = [];
  const raw = (sections.get('TimingPoints') ?? [])
    .map((line) => line.split(',').map(number))
    .sort((a, b) => a[0] - b[0]);
  const first = raw.find((point) => point[6] === 1 || point.length < 7);
  if (!first || first[1] <= 0) return fail();
  const startTime = Math.min(0, first[0]);
  bpm = 60000 / first[1];
  lastTime = startTime;
  for (const point of raw) {
    const [time, beatLength, meter = 4] = point;
    if (time < startTime || beatLength === 0) return fail();
    position += ((time - lastTime) * bpm) / 60000;
    const red = point.length < 7 || point[6] === 1;
    if (red) {
      if (beatLength <= 0) return fail();
      bpm = 60000 / beatLength;
      scroll = 1;
    } else scroll = Math.max(0.01, Math.min(10, -100 / beatLength));
    if (bpm < 1 || bpm > 1000) return fail();
    points.push({
      time,
      beatLength,
      meter,
      red,
      effects: point[7] ?? 0,
      bpm,
      scroll,
      beat: position,
    });
    lastTime = time;
  }
  const at = (time) =>
    points.filter((point) => point.time <= time).at(-1) ?? points[0];
  // Use 192nd-note subdivisions (further powers of two at high tempos), <=2ms.
  const resolution =
    48 *
    2 **
      Math.max(
        0,
        Math.ceil(
          Math.log2(
            60000 / Math.min(...points.map((point) => point.bpm)) / 48 / 4,
          ),
        ),
      );
  const quantize = (value) => Math.round(value * resolution) / resolution;
  const toBeat = (time) => {
    const point = at(time);
    return quantize(point.beat + ((time - point.time) * point.bpm) / 60000);
  };
  const multiplier = number(fields.SliderMultiplier ?? 1.4),
    tickRate = number(fields.SliderTickRate ?? 1);
  if (multiplier <= 0 || tickRate <= 0) return fail();
  const events = [],
    balloons = [];
  let gogo = false,
    hide = false,
    meter = 4;
  for (const point of points) {
    const commands = [];
    if (point.red) commands.push(`#BPMCHANGE ${decimal(point.bpm)}`);
    commands.push(
      `#SCROLL ${decimal(point.scroll * (multiplier >= 1.4 && multiplier <= 1.47 ? 1 : multiplier / 1.4))}`,
    );
    const nextGogo = !!(point.effects & 1),
      nextHide = !!(point.effects & 8);
    if (nextGogo !== gogo) {
      commands.push(nextGogo ? '#GOGOSTART' : '#GOGOEND');
      gogo = nextGogo;
    }
    if (nextHide !== hide) {
      commands.push(nextHide ? '#BARLINEOFF' : '#BARLINEON');
      hide = nextHide;
    }
    const nextMeter = point.red ? point.meter : meter;
    events.push({
      beat: quantize(point.beat),
      commands,
      ...(nextMeter !== meter ? { meter: nextMeter } : {}),
    });
    meter = nextMeter;
  }
  for (const line of sections.get('HitObjects') ?? []) {
    const values = line.split(','),
      time = number(values[2]),
      type = number(values[3]),
      sound = number(values[4]);
    const point = at(time);
    const hit = (hitSound) => {
      let kat = !!(hitSound & 10);
      if (mode === 3) {
        const columns = Math.round(number(fields.CircleSize ?? 4));
        const column = Math.min(
          columns - 1,
          Math.max(0, Math.floor((number(values[0]) * columns) / 512)),
        );
        if (columns > 1)
          kat =
            column < Math.floor(columns / 4) ||
            column >= columns - Math.ceil(columns / 4);
      }
      return String((kat ? 2 : 1) + (hitSound & 4 ? 2 : 0));
    };
    if (type & 1) events.push({ beat: toBeat(time), note: hit(sound) });
    else if (type & 2) {
      const spans = number(values[6]),
        distance = number(values[7]);
      if (!Number.isInteger(spans) || spans < 1 || distance <= 0) return fail();
      const duration = Math.floor(
        (((distance * spans) / (100 * multiplier * point.scroll)) * 60000) /
          point.bpm,
      );
      if (duration <= 0) return fail();
      if (mode !== 1 && duration < (2 * 60000) / point.bpm) {
        const spacing = Math.min(
          60000 / point.bpm / tickRate,
          duration / spans,
        );
        const sounds = values[8]?.split('|').map(number) ?? [sound];
        if (duration / spacing > TJA_LIMITS.noteSymbols) return fail();
        for (
          let offset = 0, index = 0;
          offset <= duration + spacing / 8;
          offset += spacing, index++
        )
          events.push({
            beat: toBeat(time + offset),
            note: hit(sounds[index % sounds.length]),
          });
      } else
        events.push(
          { beat: toBeat(time), note: sound & 4 ? '6' : '5' },
          { beat: toBeat(time + duration), note: '8' },
        );
    } else if (type & 8) {
      const end = number(values[5]);
      if (end <= time) return fail();
      const od = number(fields.OverallDifficulty ?? 5);
      const hits =
        (od < 5 ? 5 - (2 * (5 - od)) / 5 : 5 + (2.5 * (od - 5)) / 5) * 1.65;
      balloons.push(Math.max(1, Math.floor(((end - time) / 1000) * hits)));
      events.push(
        { beat: toBeat(time), note: '7' },
        { beat: toBeat(end), note: '8' },
      );
    } else if (type & 128) {
      const end = number(values[5]?.split(':')[0]);
      if (end <= time) return fail();
      const spacing = Math.min(60000 / point.bpm / tickRate, end - time);
      if ((end - time) / spacing > TJA_LIMITS.noteSymbols) return fail();
      for (
        let offset = 0;
        offset <= end - time + spacing / 8;
        offset += spacing
      )
        events.push({ beat: toBeat(time + offset), note: hit(sound) });
    } else return fail();
    if (events.length > TJA_LIMITS.events) return fail();
  }
  if (!events.some((event) => event.note)) return fail();
  if (gogo)
    events.push({
      beat: Math.max(...events.map((event) => event.beat)) + 1 / resolution,
      commands: ['#GOGOEND'],
    });
  const initialBpm = 60000 / first[1];
  const correction = 15 + (Number(format[1]) < 5 ? -24 : 0);
  return `${header({ TITLE: fields.TitleUnicode || fields.Title, ARTIST: fields.ArtistUnicode || fields.Artist, MAKER: fields.Creator, WAVE: fields.AudioFilename?.replace(/^"|"$/g, ''), BPM: decimal(initialBpm), OFFSET: decimal((-startTime - correction) / 1000), DEMOSTART: decimal(Math.max(0, number(fields.PreviewTime ?? 0) + correction) / 1000), ...(balloons.length ? { BALLOON: balloons.join(',') } : {}) }, fields.Version ?? '', number(fields.OverallDifficulty ?? 8))}\n${write(events, 0, initialBpm)}\n`;
}
export function convertChart(path, bytes) {
  const input = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const converted = /\.mc$/i.test(path) ? convertMc(input) : convertOsu(input);
  return {
    path: path.replace(/\.(mc|osu)$/i, '.tja'),
    bytes: new TextEncoder().encode(converted),
  };
}
