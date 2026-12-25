import { TJA_LIMITS, validateTja } from '../tja/validate.js';
import { DIFFICULTY_LEVEL_LIMITS } from '../tja/difficulty.js';
import { Fraction, gcd, ZERO, FOUR } from './fraction.js';
const fail = (reason = 'Unsupported or invalid chart') => {
  throw Error(reason);
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : fail());
const clean = (v) => String(v ?? '').replace(/[\r\n\x00-\x1f]/g, ' ');
const decimal = (v) => {
  const [mantissa, exponent] = String(v).toLowerCase().split('e');
  if (!exponent) return mantissa;
  const negative = mantissa.startsWith('-');
  const unsigned = negative ? mantissa.slice(1) : mantissa;
  const point =
    unsigned.indexOf('.') < 0 ? unsigned.length : unsigned.indexOf('.');
  const digits = unsigned.replace('.', '');
  const position = point + Number(exponent);
  const result =
    position <= 0
      ? `0.${'0'.repeat(-position)}${digits}`
      : position >= digits.length
        ? digits + '0'.repeat(position - digits.length)
        : `${digits.slice(0, position)}.${digits.slice(position)}`;
  return (negative ? '-' : '') + result;
};
const flag = (v) =>
  v === true || v === 1 ? 1 : v === false || v === 0 ? 0 : fail();
const defaultVolume = (v) => v === undefined || v === 0 || v === 100;
const META_COMMENT = '// @malody-meta ';
export function inferCourse(version) {
  // Match difficulty words, not the "ura" inside the project name "yuradan".
  if (/(?:^|[^a-z])(edit|ura|inner|extra)(?=$|[^a-z])|裏/i.test(version))
    return 'Edit';
  if (/(?:^|[^a-z])(oni|extreme|insane|mania)(?=$|[^a-z])|魔王/i.test(version))
    return 'Oni';
  if (/(?:^|[^a-z])(hard|muzukashii|muzu)(?=$|[^a-z])|困难/i.test(version))
    return 'Hard';
  if (/(?:^|[^a-z])(normal|futsuu?)(?=$|[^a-z])|普通/i.test(version))
    return 'Normal';
  if (/(?:^|[^a-z])(easy|kantan)(?=$|[^a-z])|简单/i.test(version))
    return 'Easy';
  return 'Oni';
}
const LEVELS = {
  Easy: [0, 2, 3, 4, 5],
  Normal: [0, 0, 1, 2, 3, 4, 5, 6, 6, 7],
  Hard: [0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 5, 6, 6, 7, 7, 8],
  Oni: [
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 4, 4, 5, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9,
    10,
  ],
  Edit: [
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 4, 4, 5, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9,
    10,
  ],
};
/** Numeric MC signs are decimal; recover only valid, small TJA time signatures. */
function meter(value) {
  if (Array.isArray(value)) return Fraction.beat(value);
  const beats = num(value);
  for (let d = 1; d <= 64; d++) {
    const n = Math.round((beats * d) / 4);
    if (n >= 1 && n <= 64 && Math.abs((4 * n) / d - beats) < 1e-10)
      return new Fraction(4 * n, d);
  }
  return fail('Malody meter cannot be represented in supported TJA');
}
function signature(beats) {
  const q = beats.div(FOUR);
  if (q.n < 1n || q.n > 64n || q.d > 64n || beats.compare(new Fraction(64)) > 0)
    return fail();
  // Conventional notation for whole/half quarter-beat counts.
  if ((beats.d === 1n || beats.d === 2n) && beats.n <= 64n)
    return `${beats.n}/${4n * beats.d}`;
  return `${q.n}/${q.d}`;
}
function elapsedSeconds(tempos, from, to) {
  if (to.compare(from) < 0) return -elapsedSeconds(tempos, to, from);
  let cursor = from,
    seconds = ZERO,
    bpm = tempos[0].bpm;
  for (const t of tempos) {
    if (t.beat.compare(from) <= 0) bpm = t.bpm;
    else if (t.beat.compare(to) < 0) {
      seconds = seconds.add(
        t.beat.sub(cursor).mul(new Fraction(60)).div(Fraction.number(bpm)),
      );
      cursor = t.beat;
      bpm = t.bpm;
    }
  }
  return seconds
    .add(to.sub(cursor).mul(new Fraction(60)).div(Fraction.number(bpm)))
    .number();
}
/** Native notes/effects only. No stored copy of the original note data is used. */
export function tjaToMalody(
  document,
  difficulty = document.courses[0].difficulty,
) {
  const course =
    document.courses.find((c) => c.difficulty === difficulty) ?? fail();
  const cachedLine = document.text
    .split(/\r?\n/)
    .find((line) => line.startsWith(META_COMMENT));
  const cached = cachedLine
    ? JSON.parse(cachedLine.slice(META_COMMENT.length))
    : undefined;
  const start = cached ? Fraction.beat(cached.start) : ZERO;
  const mc = {
    meta: {
      ...(cached?.meta ?? {}),
      mode: 5,
      mode_ext: {
        column: 4,
        ...(cached?.meta.mode_ext ?? {}),
        bar_begin: cached?.meta.mode_ext?.bar_begin ?? start.number(),
      },
      song: {
        title: document.headers.TITLE,
        ...(document.headers.ARTIST ? { artist: document.headers.ARTIST } : {}),
      },
      creator: document.headers.MAKER || document.headers.AUTHOR || '',
      version: cached?.meta.version ?? `${course.difficulty} ★${course.level}`,
      preview: Number(document.headers.DEMOSTART ?? 0) * 1000,
      ...(document.headers.COVER ? { cover: document.headers.COVER } : {}),
    },
    time: [],
    effect: [],
    note: [],
    extra: { tja: { course: course.difficulty, level: course.level } },
  };
  let position = start,
    bpm = Number(document.headers.BPM),
    visible = 1,
    gogo = 0;
  let index = 0,
    balloon = 0;
  let long;
  const balloons = (course.headers.BALLOON ?? '')
    .split(',')
    .filter(Boolean)
    .map(Number);
  const at = () => position.beat();
  const time = (value) => {
    const previous = mc.time.at(-1);
    if (previous && Fraction.beat(previous.beat).compare(position) === 0)
      previous.bpm = value;
    else mc.time.push({ beat: at(), bpm: value });
  };
  time(bpm);
  const effect = (values) => mc.effect.push({ beat: at(), ...values });
  effect({ hs: 1, ggt: 0, showbar: 1 });
  // DELAY has no counterpart in the fixed MC converters. Lower it into native
  // empty beat time, using a temporary BPM and restoring the source note speed.
  // This preserves playback; the original DELAY directive is outside direct roundtrip scope.
  const delay = (seconds, boundary) => {
    if (!seconds) return ZERO;
    const gap =
      seconds >= 0.06
        ? new Fraction(Math.ceil(seconds / 60))
        : new Fraction(1, 16);
    const gapBpm = (gap.number() * 60) / seconds;
    if (gapBpm < 1 || gapBpm > 1000 || gap.compare(new Fraction(64)) > 0)
      return fail('DELAY cannot be represented by supported Malody timing');
    if (boundary) effect({ sign: gap.number(), showbar: 0 });
    time(gapBpm);
    position = position.add(gap);
    time(bpm);
    if (boundary) effect({ showbar: visible });
    return gap;
  };
  const commands = (m, p, boundary) => {
    let gaps = ZERO;
    while (index < course.events.length) {
      const e = course.events[index];
      if (e.measureIndex !== m || e.position !== p) break;
      index++;
      switch (e.command) {
        case 'BPMCHANGE':
          bpm = e.value;
          time(bpm);
          break;
        case 'SCROLL':
          effect({ hs: e.value });
          break;
        case 'GOGOSTART':
          gogo = 1;
          effect({ ggt: 1 });
          break;
        case 'GOGOEND':
          gogo = 0;
          effect({ ggt: 0 });
          break;
        case 'BARLINEON':
          visible = 1;
          effect({ showbar: 1 });
          break;
        case 'BARLINEOFF':
          visible = 0;
          effect({ showbar: 0 });
          break;
        case 'DELAY':
          gaps = gaps.add(delay(e.value, boundary));
          break;
        case 'MEASURE':
        case 'TTBREAK': // Chart drawing row break; no gameplay or native MC effect.
          break;
        default:
          return fail(`TJA ${e.command} has no supported Malody counterpart`);
      }
    }
    return gaps;
  };
  for (let m = 0; m < course.measures.length; m++) {
    const measure = course.measures[m],
      slots = measure.data.length || 1;
    const length = new Fraction(4 * measure.signature[0], measure.signature[1]);
    commands(m, 0, true);
    const bar = { beat: at(), sign: length.number(), showbar: visible };
    mc.effect.push(bar);
    let gaps = ZERO;
    for (let p = 0; p < slots; p++) {
      if (p) gaps = gaps.add(commands(m, p, false));
      const symbol = measure.data[p] ?? '0';
      if (symbol === '8') {
        if (!long) return fail();
        long.endbeat = at();
        long = undefined;
      } else if (symbol !== '0') {
        if (long || !'1234567'.includes(symbol)) return fail();
        const note = {
          beat: at(),
          style: [0, 0, 2, 1, 3, 4, 5, 6][Number(symbol)],
        };
        if (symbol === '7') note.hits = balloons[balloon++];
        mc.note.push(note);
        if ('567'.includes(symbol)) long = note;
      }
      position = position.add(length.div(new Fraction(slots)));
    }
    bar.sign = length.add(gaps).number();
    meter(bar.sign); // Refuse unrepresentable signs instead of silently quantizing them.
    commands(m, measure.data.length, true);
  }
  commands(course.measures.length, 0, true);
  if (long || index !== course.events.length) return fail();
  // An end-boundary effect preserves trailing empty measures without inventing another bar.
  effect({ showbar: 0, ...(gogo ? { ggt: 0 } : {}) });
  const offset = Number(document.headers.OFFSET ?? 0);
  // MC can have tempo changes between the BGM origin and the first measure.
  // TJA stores that elapsed time in OFFSET. Recalculate the native sample origin
  // against the rebuilt tempos rather than reusing an incompatible old offset.
  const sampleOffset = cached
    ? (offset +
        elapsedSeconds(
          mc.time.map((t) => ({ beat: Fraction.beat(t.beat), bpm: t.bpm })),
          Fraction.beat(cached.sample.beat),
          start,
        )) *
      1000
    : offset * 1000;
  mc.note.push(
    cached
      ? {
          ...cached.sample,
          sound: document.headers.WAVE,
          offset:
            Math.abs(sampleOffset - (cached.sample.offset ?? 0)) < 1e-8
              ? (cached.sample.offset ?? 0)
              : sampleOffset,
        }
      : {
          beat: [0, 0, 1],
          type: 1,
          sound: document.headers.WAVE,
          offset: Fraction.number(offset).mul(new Fraction(1000)).number(),
          isBgm: true,
        },
  );
  mc.time.sort((a, b) => Fraction.beat(a.beat).compare(Fraction.beat(b.beat)));
  mc.effect.sort((a, b) =>
    Fraction.beat(a.beat).compare(Fraction.beat(b.beat)),
  );
  // The native exporter combines fields at each beat. Preserve that shape and
  // the final value of each state instead of requiring duplicate-beat handling.
  const effects = new Map();
  for (const e of mc.effect) {
    const key = JSON.stringify(e.beat);
    effects.set(key, { ...effects.get(key), ...e });
  }
  mc.effect = [...effects.values()];
  return mc;
}
/** MC -> TJA writes exact rational subdivisions and terminal commands at #END. */
export function convertMc(input) {
  const mc = JSON.parse(input.replace(/^\uFEFF/, ''));
  if (
    mc.meta?.mode !== 5 ||
    !mc.meta.song ||
    !Array.isArray(mc.time) ||
    !Array.isArray(mc.note) ||
    (mc.effect !== undefined && !Array.isArray(mc.effect))
  )
    return fail();
  if (
    mc.note.length + mc.time.length + (mc.effect?.length ?? 0) >
    TJA_LIMITS.noteSymbols
  )
    return fail();
  const tempos = mc.time
    .map((t) => {
      if (Object.keys(t).some((k) => !['beat', 'bpm'].includes(k)))
        return fail('Malody time extension has no supported TJA counterpart');
      return { beat: Fraction.beat(t.beat), bpm: num(t.bpm) };
    })
    .sort((a, b) => a.beat.compare(b.beat));
  if (!tempos.length || tempos.some((t) => t.bpm < 1 || t.bpm > 1000))
    return fail();
  const samples = mc.note.filter((n) => n.type === 1);
  if (samples.length !== 1 || !samples[0].sound)
    return fail('MC 必须包含一个独立音源，暂不支持多个采样音源。');
  const sample = samples[0];
  // Native charts also write the default BGM volume explicitly as 100.
  // Keep the existing absent/zero forms compatible without guessing custom gains.
  if (!defaultVolume(sample.vol))
    return fail('MC 音源音量暂不支持转换，请使用默认音量。');
  const notes = mc.note
    .filter((n) => n.type !== 1)
    .sort((a, b) => Fraction.beat(a.beat).compare(Fraction.beat(b.beat)));
  const declaredStart = Fraction.number(num(mc.meta.mode_ext?.bar_begin ?? 0));
  let start = declaredStart;
  const effects = [...(mc.effect ?? [])].sort((a, b) =>
    Fraction.beat(a.beat).compare(Fraction.beat(b.beat)),
  );
  const declaredMeter = meter(
    effects
      .filter(
        (e) =>
          e.sign !== undefined &&
          Fraction.beat(e.beat).compare(declaredStart) <= 0,
      )
      .at(-1)?.sign ?? 4,
  );
  // bar_begin controls the first visible native bar, not the first playable note.
  // Add hidden leading measures when native notes start earlier.
  if (notes.length) {
    const first = Fraction.beat(notes[0].beat);
    if (first.compare(start) < 0) {
      const distance = start.sub(first).div(declaredMeter);
      const count = (distance.n + distance.d - 1n) / distance.d;
      if (count > BigInt(TJA_LIMITS.measures)) return fail();
      start = start.sub(declaredMeter.mul(new Fraction(count)));
    }
  }
  const initial =
    tempos.filter((t) => t.beat.compare(start) <= 0).at(-1)?.bpm ??
    tempos[0].bpm;
  const offset =
    num(sample.offset ?? 0) / 1000 -
    elapsedSeconds(tempos, Fraction.beat(sample.beat), start);
  const events = [],
    balloons = [];
  for (const n of notes) {
    if (
      !Number.isInteger(n.style) ||
      n.style < 0 ||
      n.style > 6 ||
      (n.type !== undefined && n.type !== 0) ||
      n.sound ||
      !defaultVolume(n.vol)
    )
      return fail('Unsupported Malody note');
    events.push({
      beat: Fraction.beat(n.beat),
      note: ['1', '3', '2', '4', '5', '6', '7'][n.style],
    });
    if (n.style >= 4) {
      if (
        !n.endbeat ||
        Fraction.beat(n.endbeat).compare(Fraction.beat(n.beat)) <= 0
      )
        return fail();
      events.push({ beat: Fraction.beat(n.endbeat), note: '8' });
      if (n.style === 6) {
        if (!Number.isInteger(n.hits) || n.hits < 1 || n.hits > 100000)
          return fail();
        balloons.push(n.hits);
      }
    } else if (n.endbeat !== undefined) return fail();
  }
  for (const t of tempos)
    if (t.beat.compare(start) >= 0)
      events.push({ beat: t.beat, commands: [`#BPMCHANGE ${decimal(t.bpm)}`] });
  let nativeVisible = 1;
  for (const e of effects) {
    if (
      Object.keys(e).some(
        (k) => !['beat', 'sign', 'hs', 'ggt', 'showbar'].includes(k),
      )
    )
      return fail('Malody effect has no supported TJA counterpart');
    const commands = [];
    if (e.hs !== undefined) commands.push(`#SCROLL ${decimal(num(e.hs))}`);
    if (e.ggt !== undefined)
      commands.push(flag(e.ggt) ? '#GOGOSTART' : '#GOGOEND');
    const pos = Fraction.beat(e.beat);
    if (e.showbar !== undefined) {
      const visible = flag(e.showbar);
      if (pos.compare(declaredStart) <= 0) nativeVisible = visible;
      commands.push(
        (
          pos.compare(declaredStart) < 0 && start.compare(declaredStart) < 0
            ? 0
            : visible
        )
          ? '#BARLINEON'
          : '#BARLINEOFF',
      );
    }
    events.push({
      beat: pos.compare(start) < 0 ? start : pos,
      commands,
      ...(e.sign !== undefined &&
      !(start.compare(declaredStart) < 0 && pos.compare(declaredStart) < 0)
        ? { meter: meter(e.sign) }
        : {}),
    });
  }
  if (start.compare(declaredStart) < 0) {
    events.push({
      beat: start,
      commands: ['#BARLINEOFF'],
      meter: declaredMeter,
    });
    events.push({
      beat: declaredStart,
      commands: [nativeVisible ? '#BARLINEON' : '#BARLINEOFF'],
      meter: declaredMeter,
    });
  }
  events.sort((a, b) => a.beat.compare(b.beat));
  if (!events.length) return fail();
  const end = events.at(-1).beat;
  const lines = ['#START'];
  let writtenMeter = FOUR;
  let gogo = false,
    index = 0,
    count = 0,
    symbols = 0,
    currentMeter = FOUR;
  const emit = (group) => {
    for (const event of group)
      for (const command of event.commands ?? []) {
        if (command === '#GOGOSTART' || command === '#GOGOEND') {
          const next = command === '#GOGOSTART';
          if (next === gogo) continue;
          gogo = next;
        }
        lines.push(command);
      }
  };
  let cursor = start;
  const noteAtCursor = () => {
    for (let i = index; i < events.length; i++) {
      const comparison = events[i].beat.compare(cursor);
      if (comparison > 0) break;
      if (comparison === 0 && events[i].note) return true;
    }
    return false;
  };
  while (cursor.compare(end) < 0 || noteAtCursor() || !count) {
    if (++count > TJA_LIMITS.measures) return fail();
    for (
      let i = index;
      i < events.length && events[i].beat.compare(cursor) === 0;
      i++
    )
      if (events[i].meter) currentMeter = events[i].meter;
    let next = cursor.add(currentMeter);
    for (
      let i = index;
      i < events.length && events[i].beat.compare(next) < 0;
      i++
    ) {
      if (events[i].meter && events[i].beat.compare(cursor) > 0) {
        next = events[i].beat;
        break;
      }
    }
    const length = next.sub(cursor);
    if (length.compare(writtenMeter) !== 0) {
      lines.push(`#MEASURE ${signature(length)}`);
      writtenMeter = length;
    }
    const group = [];
    while (index < events.length && events[index].beat.compare(next) < 0)
      group.push(events[index++]);
    let divisions = 1n;
    for (const e of group) {
      const divisor = e.beat.sub(cursor).div(length).d;
      divisions = (divisions / gcd(divisions, divisor)) * divisor;
      if (divisions > BigInt(TJA_LIMITS.lineLength))
        return fail('MC subdivision exceeds supported TJA grid');
    }
    if ((symbols += Number(divisions)) > TJA_LIMITS.noteSymbols) return fail();
    const cells = new Map();
    for (const e of group) {
      const pos = e.beat.sub(cursor).div(length).mul(new Fraction(divisions));
      if (pos.d !== 1n) return fail();
      const p = Number(pos.n);
      cells.set(p, [...(cells.get(p) ?? []), e]);
    }
    let row = '';
    for (let p = 0; p < Number(divisions); p++) {
      const cell = cells.get(p) ?? [];
      if (cell.some((e) => e.commands?.length)) {
        if (row) {
          lines.push(row);
          row = '';
        }
        emit(cell);
      }
      const hits = cell.filter((e) => e.note);
      if (hits.length > 1)
        return fail('Overlapping notes have no supported TJA counterpart');
      row += hits[0]?.note ?? '0';
    }
    lines.push(`${row},`);
    cursor = next;
  }
  emit(events.slice(index));
  if (gogo) lines.push('#GOGOEND');
  lines.push('#END');
  const version = clean(mc.meta.version),
    course = mc.extra?.tja?.course ?? inferCourse(version);
  if (!Object.hasOwn(LEVELS, course)) return fail();
  const table = LEVELS[course];
  const lv = Number(/l(?:v|evel)\s*\.?\s*(\d+)/i.exec(version)?.[1] ?? 0);
  const star = Number(/★\s*(\d+)/.exec(version)?.[1] ?? 0);
  const level =
    mc.extra?.tja?.level ??
    (star || (lv ? table[Math.min(lv, table.length - 1)] : 10));
  const values = {
    TITLE: clean(mc.meta.song.title),
    ARTIST: clean(mc.meta.song.artist),
    MAKER: clean(mc.meta.creator),
    ...(mc.meta.cover ? { COVER: clean(mc.meta.cover) } : {}),
    WAVE: clean(sample.sound),
    BPM: decimal(initial),
    OFFSET: decimal(offset),
    DEMOSTART: decimal(Math.max(0, num(mc.meta.preview ?? 0) / 1000)),
    COURSE: course,
    LEVEL: Math.max(
      1,
      Math.min(DIFFICULTY_LEVEL_LIMITS[course], Math.round(level)),
    ),
    ...(balloons.length ? { BALLOON: balloons.join(',') } : {}),
  };
  // Only metadata/sample origin is retained. Notes, timing and effects are always rebuilt.
  const comment =
    META_COMMENT +
    JSON.stringify({
      meta: mc.meta,
      sample,
      start: start.beat(),
    });
  if (comment.length > TJA_LIMITS.lineLength) return fail();
  const output = `${comment}\n${Object.entries(values)
    .map(([k, v]) => `${k}:${v}`)
    .join('\n')}\n${lines.join('\n')}\n`;
  const checked = validateTja(new TextEncoder().encode(output), {
    encoding: 'utf-8',
    skipByteLimit: true,
  });
  if (!checked.ok) return fail('Converted MC is outside supported TJA');
  return output;
}
