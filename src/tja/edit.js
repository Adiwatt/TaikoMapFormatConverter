import { Fraction, gcd, ZERO, FOUR } from '../formats/fraction.js';
import { validateTja, TJA_LIMITS } from './validate.js';

const EPS = 1e-7;
const lengthOf = ([n, d]) => new Fraction(n * 4, d);

export function floorIndex(items, value, key) {
  let lo = 0,
    hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(items[mid]) <= value) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

// Index the original text, including split measures and several commas on a line.
// A normal edit patches just the relevant slots, leaving comments and headers intact.
export function parseDraft(text, tjaPath) {
  const result = validateTja(new TextEncoder().encode(text), {
    encoding: 'utf-8',
    tjaPath,
    ignoreUnsupportedHeaders: true,
  });
  if (!result.ok) {
    const issue = result.issues.find((i) => i.severity === 'error');
    throw Error(
      (issue.line ? '第 ' + issue.line + ' 行 · ' : '') + issue.message,
    );
  }
  const document = result.document;
  if (document.courses.length !== 1) throw Error('一次只能编辑一个难度。');
  const course = document.courses[0];
  let exact = ZERO;
  const bars = course.measures.map(
    ({ data, signature, displayMeter }, index) => {
      const length = lengthOf(signature),
        start = exact;
      exact = exact.add(length);
      return {
        index,
        start,
        beat: start.number(),
        length,
        end: exact.number(),
        data,
        signature: signature.join('/'),
        meter: displayMeter ?? signature.join('/'),
        offsets: [],
        commands: [],
        comments: [],
      };
    },
  );
  let index = 0,
    offset = 0,
    active = false,
    begin,
    finish;
  const lines = text.split('\n'),
    lineOffsets = [];
  for (const line of lines) {
    const at = offset;
    lineOffsets.push(at);
    offset += line.length + 1;
    const content = line.split('//', 1)[0];
    if (/^\s*#START\s*$/i.test(content)) {
      begin = offset;
      active = true;
      continue;
    }
    if (!active) continue;
    if (/^\s*#END\s*$/i.test(content)) {
      finish = at;
      break;
    }
    if (!content.trimStart().startsWith('#')) {
      for (const token of content.matchAll(/[0-8,]/g)) {
        const bar = bars[index];
        if (token[0] === ',') {
          bar.comma = at + token.index;
          index++;
        } else bar.offsets.push(at + token.index);
      }
    }
    const comment = line.slice(content.length).trim();
    if (comment && bars[index]) {
      const hint =
        !content.trim() &&
        course.measures[index].displayMeter &&
        /^\/\/\s*@meter \d+\/\d+$/.test(comment);
      if (!hint)
        bars[index].comments.push({
          position: bars[index].offsets.length,
          raw: comment,
        });
    }
  }

  const notes = [],
    commands = [],
    anchors = [];
  let bpm = Number(document.headers.BPM),
    seconds = -Number(document.headers.OFFSET);
  const clock = [{ beat: 0, seconds, bpm }];
  for (const event of course.events) {
    const bar = bars[event.measureIndex];
    const beat = bar
      ? bar.beat +
        (bar.length.number() * event.position) / (bar.data.length || 1)
      : exact.number();
    const from = lineOffsets[event.line - 1],
      raw = lines[event.line - 1].split('//', 1)[0].trim();
    const command = {
      ...event,
      beat,
      from,
      to: from + lines[event.line - 1].indexOf(raw) + raw.length,
      raw,
    };
    bar?.commands.push(command);
    commands.push(command);
    anchors.push({ offset: from, beat });
    if (event.command === 'BPMCHANGE') bpm = event.value;
    if (event.command === 'DELAY' || event.command === 'BPMCHANGE') {
      seconds =
        event.timeSeconds + (event.command === 'DELAY' ? event.value : 0);
      clock.push({ beat, seconds, bpm });
    }
  }
  let long,
    balloon = 0;
  for (const bar of bars) {
    bar.sourceStart = Math.min(
      bar.commands[0]?.from ?? bar.comma,
      bar.offsets[0] ?? bar.comma,
    );
    bar.sourceLine = floorIndex(lineOffsets, bar.sourceStart, (n) => n);
    bar.endLine = course.measures[bar.index].line - 1;
    bar.offsets.forEach((offset, p) => {
      const beat = bar.beat + (bar.length.number() * p) / bar.data.length;
      const symbol = bar.data[p];
      anchors.push({ offset, beat });
      if (symbol === '0') return;
      const note = { beat, symbol, offset };
      notes.push(note);
      if ('567'.includes(symbol)) long = note;
      if (symbol === '7') note.balloon = balloon++;
      if (symbol === '8') {
        long.pair = note;
        note.pair = long;
        long = null;
      }
    });
    anchors.push({
      offset: bar.comma,
      beat: bar.data.length ? bar.end : bar.beat,
    });
  }
  anchors.sort((a, b) => a.offset - b.offset);
  const end = exact.number();
  const barAt = (beat) => bars[floorIndex(bars, beat + EPS, (b) => b.beat)];
  const timeAt = (beat) => {
    const point = clock[floorIndex(clock, beat + EPS, (p) => p.beat)];
    return point.seconds + ((beat - point.beat) * 60) / point.bpm;
  };
  const beatAt = (time) => {
    const i = floorIndex(clock, time, (p) => p.seconds),
      p = clock[i];
    return Math.max(
      0,
      Math.min(
        end,
        clock[i + 1]?.beat ?? end,
        p.beat + ((time - p.seconds) * p.bpm) / 60,
      ),
    );
  };
  return {
    text,
    document,
    course,
    bars,
    notes,
    commands,
    anchors,
    lineOffsets,
    begin,
    finish,
    end,
    barAt,
    timeAt,
    beatAt,
    atOffset: (offset) =>
      anchors[floorIndex(anchors, offset, (a) => a.offset)].beat,
    atBeat: (beat) =>
      anchors[floorIndex(anchors, beat + EPS, (a) => a.beat)].offset,
  };
}

export function snap(model, beat, grid) {
  const bar = model.barAt(Math.max(0, beat));
  return Math.min(
    model.end,
    bar.end,
    bar.beat +
      (Math.max(0, Math.round(((beat - bar.beat) * grid) / 4)) * 4) / grid,
  );
}

function fraction(value, limit = TJA_LIMITS.lineLength) {
  for (let d = 1; d <= limit; d++) {
    const n = Math.round(value * d);
    if (Math.abs(value * d - n) < EPS) return new Fraction(n, d);
  }
  throw Error('这个落点超出 TJA 可表示的精度，请换一个网格。');
}

function lcm(a, b) {
  const n = (a / gcd(a, b)) * b;
  if (n > BigInt(TJA_LIMITS.lineLength))
    throw Error('合并网格后小节过密，请换一个细分。');
  return n;
}

function patch(text, changes) {
  let offset = 0;
  const output = [];
  for (const [from, to, value] of changes.sort((a, b) => a[0] - b[0])) {
    output.push(text.slice(offset, from), value);
    offset = to;
  }
  return output.join('') + text.slice(offset);
}

// Expand only the affected measure to a common subdivision for all requested hits.
function put(model, entries, changes = []) {
  const groups = new Map();
  for (const entry of entries) {
    const { beat } = entry;
    if (beat >= model.end - EPS) throw Error('请在谱面结束前选择落点。');
    const bar = model.barAt(beat);
    if (!groups.has(bar)) groups.set(bar, []);
    groups.get(bar).push({
      ...entry,
      pos: fraction((beat - bar.beat) / bar.length.number()),
    });
  }
  for (const [bar, cells] of groups) {
    const count = bar.data.length || 1;
    const size = Number(cells.reduce((n, c) => lcm(n, c.pos.d), BigInt(count)));
    const stride = size / count,
      pieces = new Map();
    for (const { pos, symbol, raw } of cells) {
      const p = Number((pos.n * BigInt(size)) / pos.d);
      pieces.set(p, { symbol, raw });
    }
    for (let i = 0; i < count; i++) {
      let chunk = '';
      for (let j = 0; j < stride; j++) {
        const cell = pieces.get(i * stride + j);
        if (cell?.raw) chunk += '\n' + cell.raw + '\n';
        chunk += cell?.symbol ?? (j === 0 ? (bar.data[i] ?? '0') : '0');
      }
      const offset = bar.offsets[i] ?? bar.comma;
      if (chunk.startsWith('\n') && model.text[offset - 1] === '\n')
        chunk = chunk.slice(1);
      if (chunk !== bar.data[i])
        changes.push([offset, offset + (bar.data.length ? 1 : 0), chunk]);
    }
  }
  return patch(model.text, changes);
}

export function placeNote(model, beat, symbol, end, hits = 5) {
  const note = model.notes.find((n) => Math.abs(n.beat - beat) < EPS);
  const changes = [];
  const balloons = (model.course.headers.BALLOON || '')
    .split(',')
    .filter(Boolean);
  const balloon = note?.symbol === '8' ? note.pair : note;
  let update = false;
  if (balloon?.symbol === '7') {
    balloons.splice(balloon.balloon, 1);
    update = true;
  }
  const entries = [{ beat, symbol }];
  if (note?.pair) {
    if ('567'.includes(symbol)) throw Error('请先删除原来的连打或气球。');
    entries.push({ beat: note.pair.beat, symbol: '0' });
  }
  if ('567'.includes(symbol)) {
    if (!(end > beat + EPS)) throw Error('终点必须晚于起点。');
    if (model.notes.some((n) => n.beat > beat + EPS && n.beat <= end + EPS))
      throw Error('连打或气球不能覆盖其他音符，请重新选择终点。');
    entries.push({ beat: end, symbol: '8' });
    if (symbol === '7') {
      const index = model.notes.filter(
        (n) => n.symbol === '7' && n.beat < beat - EPS,
      ).length;
      balloons.splice(index, 0, hits);
      update = true;
    }
  }
  if (update) {
    const header = /^[ \t]*BALLOON:.*$/im.exec(model.text);
    const line = 'BALLOON:' + balloons.join(',');
    if (header)
      changes.push([header.index, header.index + header[0].length, line]);
    else {
      const start = model.text.lastIndexOf('\n', model.begin - 2) + 1;
      changes.push([start, start, line + '\n']);
    }
  }
  return put(model, entries, changes);
}

export function setCommand(model, beat, name, value) {
  const matches = model.commands.filter(
    (e) => Math.abs(e.beat - beat) < EPS && e.command === name,
  );
  const raw = '#' + name + (value === undefined ? '' : ' ' + value);
  if (matches.length) {
    return patch(
      model.text,
      matches.map((e, i) => [e.from, e.to, value === null || i ? '' : raw]),
    );
  }
  if (value === null) return model.text;
  return put(model, [{ beat, raw }]);
}

export function setRowBeats(model, value) {
  const header = /^[ \t]*TTROWBEAT:.*(?:\n|$)/im.exec(model.text);
  const line = value === '' ? '' : 'TTROWBEAT:' + value + '\n';
  if (header)
    return patch(model.text, [
      [header.index, header.index + header[0].length, line],
    ]);
  const start = model.text.lastIndexOf('\n', model.begin - 2) + 1;
  return patch(model.text, [[start, start, line]]);
}

export function hasBreak(model, beat) {
  return model.commands.some(
    (e) => e.command === 'TTBREAK' && Math.abs(e.beat - beat) < EPS,
  );
}

export function toggleBreak(model, beat) {
  if (hasBreak(model, beat)) {
    return patch(
      model.text,
      model.commands
        .filter((e) => e.command === 'TTBREAK' && Math.abs(e.beat - beat) < EPS)
        .map((e) => [e.from, e.to + (model.text[e.to] === '\n' ? 1 : 0), '']),
    );
  }
  if (beat <= EPS || beat >= model.end - EPS)
    throw Error('请在谱面中间选择换行位置。');
  return setCommand(model, beat, 'TTBREAK');
}

export function toggleGogo(model, beat) {
  const events = model.commands.filter((e) => e.command.startsWith('GOGO'));
  const i = events.findIndex((e) => e.beat >= beat - EPS);
  const next = events[i];
  const prev = i < 0 ? events.at(-1) : events[i - 1];
  if (next && Math.abs(next.beat - beat) < EPS) {
    const pair = next.command === 'GOGOSTART' ? events[i + 1] : prev;
    return patch(
      model.text,
      [next, pair].filter(Boolean).map((e) => [e.from, e.to, '']),
    );
  }
  const name = prev?.command === 'GOGOSTART' ? 'GOGOEND' : 'GOGOSTART';
  // Move a following boundary of the same type instead of nesting Go-Go zones.
  return put(
    model,
    [{ beat, raw: '#' + name }],
    next ? [[next.from, next.to, '']] : [],
  );
}

function shortSignature(length) {
  const ratio = length.div(FOUR);
  if (ratio.n > 64n || ratio.d > 64n)
    throw Error('截断小节无法用 TJA 拍号表示，请调整落点。');
  if (length.n <= 64n && length.d <= 16n) return length.n + '/' + length.d * 4n;
  return ratio.n + '/' + ratio.d;
}

// A meter starts at an absolute beat. TJA instead describes each comma's duration.
// Keep exact positions and cut short bars at meter changes and at the original end.
export function changeMeter(model, beat, value) {
  const parts = value.trim().split('/').map(Number);
  if (
    parts.length !== 2 ||
    parts.some((v) => !Number.isInteger(v) || v < 1 || v > 64) ||
    parts[0] > 16 * parts[1]
  )
    throw Error('请输入有效拍号，例如 3/4 或 6/8。');
  if (beat >= model.end - EPS) throw Error('请在谱面结束前选择落点。');
  const bar = model.barAt(beat);
  const where = bar.start.add(
    fraction((beat - bar.beat) / bar.length.number()).mul(bar.length),
  );
  const meters = [];
  const content = [];
  for (const b of model.bars) {
    if (b.meter !== meters.at(-1)?.meter)
      meters.push({ at: b.start, meter: b.meter });
    const step = b.length.div(new Fraction(b.data.length || 1));
    const at = (p) => b.start.add(step.mul(new Fraction(p)));
    for (const e of [...b.commands, ...b.comments])
      if (e.command !== 'MEASURE')
        content.push({ at: at(e.position), raw: e.raw });
    for (let i = 0; i < b.data.length; i++)
      if (b.data[i] !== '0') content.push({ at: at(i), symbol: b.data[i] });
  }
  content.sort((a, b) => a.at.compare(b.at));
  const existing = meters.find((m) => !m.at.compare(where));
  if (bar.meter === parts.join('/') && bar.start.compare(where) === 0)
    return model.text;
  if (existing) existing.meter = parts.join('/');
  else meters.push({ at: where, meter: parts.join('/') });
  meters.sort((a, b) => a.at.compare(b.at));
  const changes = meters.filter(
    (m, i) =>
      !i ||
      m.meter !== meters[i - 1].meter ||
      (!m.at.compare(where) && !existing),
  );
  const last = model.bars.at(-1),
    end = last.start.add(last.length);
  const lines = [];
  let written = '4/4',
    cursor = ZERO,
    k = 0,
    index = 0,
    count = 0,
    symbols = 0;
  while (cursor.compare(end) < 0) {
    if (++count > TJA_LIMITS.measures) throw Error('改拍后小节过多。');
    if (changes[k + 1]?.at.compare(cursor) === 0) k++;
    const meter = changes[k].meter,
      length = lengthOf(meter.split('/').map(Number));
    let next = cursor.add(length);
    const boundary = changes[k + 1]?.at ?? end;
    const cut = next.compare(boundary) > 0;
    if (cut) next = boundary;
    const span = next.sub(cursor);
    const actual = cut ? shortSignature(span) : meter;
    if (actual !== written) lines.push('#MEASURE ' + actual);
    written = actual;
    // Preserve the editor's nominal meter when a partial bar needs a different TJA length.
    if (cut) lines.push('// @meter ' + meter);
    const group = [];
    let size = 1n;
    while (index < content.length && content[index].at.compare(next) < 0) {
      const item = content[index++],
        pos = item.at.sub(cursor).div(span);
      size = lcm(size, pos.d);
      group.push({ ...item, pos });
    }
    if ((symbols += Number(size)) > TJA_LIMITS.noteSymbols)
      throw Error('改拍后音符格数超限。');
    const digits = Array(Number(size)).fill('0'),
      prefixes = new Map();
    for (const { pos, symbol, raw } of group) {
      const p = Number((pos.n * size) / pos.d);
      if (symbol) digits[p] = symbol;
      else prefixes.set(p, (prefixes.get(p) ?? '') + raw + '\n');
    }
    let row = '';
    for (let i = 0; i < digits.length; i++) {
      if (prefixes.has(i)) {
        if (row) lines.push(row);
        row = '';
        lines.push(prefixes.get(i).trimEnd());
      }
      row += digits[i];
    }
    lines.push(row + ',');
    cursor = next;
  }
  for (const item of content.slice(index)) lines.push(item.raw);
  // Directives and comments after the last comma belong to the end boundary.
  const tail = model.text.slice(last.comma + 1, model.finish).trimStart();
  return (
    model.text.slice(0, model.begin) +
    lines.join('\n') +
    '\n' +
    tail +
    model.text.slice(model.finish)
  );
}
