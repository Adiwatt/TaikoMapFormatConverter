/** Independent bounded TJA preflight; never opens WAVE, uploads files or interprets HTML. */
export const TJA_PARSER_VERSION = 'yuradan-tja/1.1.0';
export const TJA_LIMITS = Object.freeze({
  bytes: 2 * 1024 * 1024,
  lines: 30_000,
  lineLength: 16_384,
  courses: 5,
  measures: 10_000,
  noteSymbols: 200_000,
  events: 20_000,
  durationSeconds: 1_200,
});
const difficulties = ['Easy', 'Normal', 'Hard', 'Oni', 'Edit'];
const globalHeaders = new Set([
  'TITLE',
  'SUBTITLE',
  'BPM',
  'WAVE',
  'OFFSET',
  'DEMOSTART',
  'GENRE',
  'MAKER',
  'ARTIST',
  'AUTHOR',
  'COVER',
  'SONGVOL',
  'SEVOL',
  'SCOREMODE',
]);
const courseHeaders = new Set([
  'COURSE',
  'LEVEL',
  'BALLOON',
  'SCOREINIT',
  'SCOREDIFF',
  'TTROWBEAT',
]);
const numericHeaders = {
  BPM: [1, 1000],
  OFFSET: [-1200, 1200],
  DEMOSTART: [0, 1200],
  SONGVOL: [0, 100],
  SEVOL: [0, 100],
  SCOREMODE: [0, 2, true],
  LEVEL: [1, 10, true],
  SCOREINIT: [0, 1_000_000, true],
  SCOREDIFF: [0, 1_000_000, true],
  TTROWBEAT: [1, 64, true],
};
const branchCommands = new Set([
  'BRANCHSTART',
  'BRANCHEND',
  'N',
  'E',
  'M',
  'SECTION',
  'LEVELHOLD',
]);
const noArgumentCommands = new Set([
  'GOGOSTART',
  'GOGOEND',
  'BARLINEOFF',
  'BARLINEON',
  'TTBREAK',
]);
function filterUnsupportedHeaders(text) {
  let inChart = false;
  // Keep line separators and empty placeholders so diagnostics retain source line numbers.
  return text
    .split(/(\r\n?|\n)/)
    .map((line) => {
      const content = line
        .trim()
        .replace(/\/\/.*$/, '')
        .trim();
      if (/^#START(?:\s|$)/i.test(content)) inChart = true;
      else if (/^#END(?:\s|$)/i.test(content)) inChart = false;
      if (inChart) return line;
      const key = /^([A-Z][A-Z0-9_]*):/i.exec(line.trim())?.[1].toUpperCase();
      return key && !globalHeaders.has(key) && !courseHeaders.has(key)
        ? ''
        : line;
    })
    .join('');
}
function numberWithin(value, minimum, maximum, integer = false) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) &&
    n >= minimum &&
    n <= maximum &&
    (!integer || Number.isInteger(n))
    ? n
    : null;
}
/** Package identities only. No URL decoding, disk paths or platform-dependent case folding. */
export function normalizePackagePath(path) {
  if (
    !path ||
    path.length > 1024 ||
    /[\u0000-\u001f\u007f<>:"|?*]/.test(path) ||
    /^(?:\/|\\)/.test(path)
  )
    return null;
  const parts = path.replaceAll('\\', '/').split('/');
  const normalized = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (
      !part ||
      part === '..' ||
      /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
      return null;
    normalized.push(part);
  }
  return normalized.length ? normalized.join('/') : null;
}
export function validateTja(input, options = {}) {
  const issues = [];
  const result = {
    ok: false,
    parserVersion: TJA_PARSER_VERSION,
    issues,
  };
  const error = (code, message, line) => {
    if (issues.length < 100)
      issues.push({ code, message, line, severity: 'error' });
  };
  if (!options.skipByteLimit && input.byteLength > TJA_LIMITS.bytes) {
    error('BYTE_LIMIT', 'TJA 超过 2 MiB 上限。');
    return result;
  }
  const bom = input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf;
  const candidates = {};
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      candidates[encoding] = new TextDecoder(encoding, { fatal: true }).decode(
        input,
      );
    } catch {
      /* Invalid byte sequences never become replacement characters. */
    }
  }
  const encoding =
    options.encoding ??
    (bom
      ? 'utf-8'
      : candidates['utf-8'] !== undefined &&
          (candidates.shift_jis === undefined ||
            candidates['utf-8'] === candidates.shift_jis)
        ? 'utf-8'
        : candidates['utf-8'] === undefined &&
            candidates.shift_jis !== undefined
          ? 'shift_jis'
          : undefined);
  if (!encoding) {
    error(
      Object.keys(candidates).length
        ? 'ENCODING_AMBIGUOUS'
        : 'ENCODING_INVALID',
      Object.keys(candidates).length
        ? 'UTF-8 与 Shift-JIS 解码结果不同，请明确选择编码。'
        : '文件不是有效的 UTF-8 或 Shift-JIS。',
    );
    return result;
  }
  if (bom && encoding !== 'utf-8') {
    error('ENCODING_BOM_CONFLICT', 'UTF-8 BOM 与所选编码冲突。');
    return result;
  }
  const decoded = candidates[encoding];
  if (decoded === undefined) {
    error('ENCODING_INVALID', `文件不能按 ${encoding} 严格解码。`);
    return result;
  }
  const firstEnd = options.firstCourseOnly
    ? /^\s*#END\s*(?:\/\/[^\r\n]*)?(?:\r?\n|$)/im.exec(decoded)
    : null;
  const selectedText = firstEnd
    ? decoded.slice(0, firstEnd.index + firstEnd[0].length)
    : decoded;
  const text = options.ignoreUnsupportedHeaders
    ? filterUnsupportedHeaders(selectedText)
    : selectedText;
  result.encoding = encoding;
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd\ufeff\u2028\u2029]/.test(
      text,
    )
  ) {
    error('CONTROL_CHARACTER', '文本含禁止的控制字符、替代字符或内部 BOM。');
    return result;
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > TJA_LIMITS.lines) {
    error('LINE_LIMIT', 'TJA 超过 30000 行上限。');
    return result;
  }
  const headers = {};
  const courses = [];
  let pendingHeaders = {};
  let current = null;
  let data = '';
  let signature = [4, 4];
  let displayMeter;
  let noteSymbols = 0,
    measureCount = 0,
    eventCount = 0;
  let gogo = false;
  let stopped = false;
  const numeric = (key, value, line) => {
    // Empty score hints are optional in simulator exports; keep the original text.
    if (!value && ['SCOREINIT', 'SCOREDIFF'].includes(key)) return;
    const range = numericHeaders[key];
    if (range && numberWithin(value, ...range) === null)
      error(
        'HEADER_NUMBER',
        `${key} 数值无效，允许 ${range[0]} 至 ${range[1]}${range[2] ? ' 的整数' : ''}。`,
        line,
      );
  };
  const addEvent = (command, line, value) => {
    if (++eventCount > TJA_LIMITS.events) {
      error('EVENT_LIMIT', '指令数超过 20000 上限。', line);
      stopped = true;
      return;
    }
    current.events.push({
      command,
      value,
      line,
      measureIndex: current.measures.length,
      position: data.length,
    });
  };
  for (
    let idx = 0;
    idx < lines.length && !stopped && issues.length < 100;
    idx++
  ) {
    const lineNumber = idx + 1;
    if (lines[idx].length > TJA_LIMITS.lineLength) {
      error('LINE_LENGTH_LIMIT', '单行超过 16384 字符上限。', lineNumber);
      break;
    }
    // Header values remain literal text; an embedded URL must reach WAVE path validation intact.
    const trimmed = lines[idx].trim();
    // A partial bar can have a shorter TJA duration than its displayed meter.
    if (current && !data && trimmed.startsWith('//')) {
      const hint = /^\/\/\s*@meter (\d{1,2})\/(\d{1,2})$/.exec(trimmed);
      if (hint && +hint[1] >= 1 && +hint[1] <= 64 && +hint[2] >= 1 &&
        +hint[2] <= 64 && +hint[1] <= 16 * +hint[2])
        displayMeter = hint[1] + '/' + hint[2];
    }
    if (!trimmed || trimmed.startsWith('//')) continue;
    const header = /^([A-Z][A-Z0-9]*):(.*)$/i.exec(trimmed);
    if (header) {
      const key = header[1].toUpperCase(),
        value = header[2].trim();
      if (current) {
        error(
          'HEADER_IN_CHART',
          `谱面 START / END 内不允许 ${key} 头字段。`,
          lineNumber,
        );
        continue;
      }
      if (!globalHeaders.has(key) && !courseHeaders.has(key)) {
        error(
          'UNSUPPORTED_HEADER',
          `尚未支持头字段 ${key}，不会静默丢弃。`,
          lineNumber,
        );
        continue;
      }
      if (globalHeaders.has(key) && courses.length) {
        error(
          'GLOBAL_HEADER_ORDER',
          `${key} 必须在第一份谱面之前定义。`,
          lineNumber,
        );
        continue;
      }
      const target = globalHeaders.has(key) ? headers : pendingHeaders;
      if (key === 'COURSE' && pendingHeaders.COURSE) {
        error('COURSE_WITHOUT_CHART', '上一难度尚未 START / END。', lineNumber);
        continue;
      }
      if (Object.hasOwn(target, key)) {
        error('DUPLICATE_HEADER', `${key} 重复定义。`, lineNumber);
        continue;
      }
      target[key] = value;
      numeric(key, value, lineNumber);
      if (
        key === 'BALLOON' &&
        value &&
        (!/^\d+(?:\s*,\s*\d+)*$/.test(value) ||
          value
            .split(',')
            .some((v) => numberWithin(v.trim(), 1, 100_000, true) === null))
      )
        error(
          'BALLOON_VALUE',
          'BALLOON 必须为 1 至 100000 的逗号分隔整数。',
          lineNumber,
        );
      continue;
    }
    const content = trimmed.replace(/\/\/.*$/, '').trim();
    if (!content) continue;
    const command = /^#([A-Z]+)(?:\s+(.*))?$/i.exec(content);
    if (command) {
      const name = command[1].toUpperCase(),
        argument = command[2]?.trim() ?? '';
      if (name === 'START') {
        if (current) {
          error('START_NESTED', 'START 不允许嵌套。', lineNumber);
          continue;
        }
        if (argument) {
          error(
            'UNSUPPORTED_PLAYER',
            '暂不支持 START P1 / P2 或其他参数。',
            lineNumber,
          );
          continue;
        }
        const raw = pendingHeaders.COURSE?.toLowerCase();
        const difficulty = difficulties.find(
          (d, i) => d.toLowerCase() === raw || String(i) === raw,
        );
        if (!difficulty)
          error(
            'COURSE_INVALID',
            'COURSE 必须明确为 Easy / Normal / Hard / Oni / Edit 或 0 至 4；段位与塔格式另行适配。',
            lineNumber,
          );
        if (!pendingHeaders.LEVEL)
          error('LEVEL_REQUIRED', '每个 COURSE 必须有 LEVEL。', lineNumber);
        if (courses.length >= TJA_LIMITS.courses) {
          error('COURSE_LIMIT', '难度数量超过 5。', lineNumber);
          break;
        }
        if (courses.some((c) => c.difficulty === difficulty))
          error(
            'COURSE_DUPLICATE',
            '相同难度重复定义，需明确玩家或版本后再支持。',
            lineNumber,
          );
        current = {
          difficulty: difficulty ?? 'Easy',
          level: Number(pendingHeaders.LEVEL),
          headers: pendingHeaders,
          measures: [],
          events: [],
          statistics: emptyStatistics(),
        };
        pendingHeaders = {};
        data = '';
        signature = [4, 4];
        displayMeter = undefined;
        gogo = false;
        continue;
      }
      if (name === 'END') {
        if (!current) {
          error('END_WITHOUT_START', 'END 没有对应的 START。', lineNumber);
          continue;
        }
        if (argument) error('END_ARGUMENT', 'END 不接受参数。', lineNumber);
        if (data)
          error('MEASURE_UNTERMINATED', 'END 前的小节缺少逗号。', lineNumber);
        if (!current.measures.length)
          error('CHART_EMPTY', '谱面必须至少包含一个完整小节。', lineNumber);
        // End-boundary directives keep their source order and apply after the last measure.
        if (gogo)
          issues.push({
            code: 'GOGO_IMPLICIT_END',
            message: 'GOGO 区间在 END 处结束。',
            line: lineNumber,
            severity: 'warning',
          });
        calculate(
          current,
          Number(headers.BPM),
          Number(headers.OFFSET),
          error,
          headers.SCOREMODE,
        );
        courses.push(current);
        current = null;
        continue;
      }
      if (!current) {
        error(
          'COMMAND_OUTSIDE_CHART',
          `${name} 必须在 START / END 内。`,
          lineNumber,
        );
        continue;
      }
      if (branchCommands.has(name)) {
        error(
          'UNSUPPORTED_BRANCH',
          `暂不支持分支指令 ${name}；需保留各分支并独立统计，不能将分支相加。`,
          lineNumber,
        );
        continue;
      }
      if (noArgumentCommands.has(name)) {
        if (argument)
          error('COMMAND_ARGUMENT', `${name} 不接受参数。`, lineNumber);
        if (name === 'GOGOSTART') {
          if (gogo) error('GOGO_NESTED', 'GOGOSTART 不允许嵌套。', lineNumber);
          gogo = true;
        }
        if (name === 'GOGOEND') {
          if (!gogo)
            error('GOGO_END', 'GOGOEND 没有对应的 GOGOSTART。', lineNumber);
          gogo = false;
        }
        addEvent(name, lineNumber);
        continue;
      }
      if (name === 'MEASURE') {
        const match = /^(\d+)\s*\/\s*(\d+)$/.exec(argument);
        if (
          !match ||
          numberWithin(match[1], 1, 64, true) === null ||
          numberWithin(match[2], 1, 64, true) === null ||
          Number(match[1]) / Number(match[2]) > 16
        ) {
          error(
            'MEASURE_VALUE',
            '拍号分子分母必须为 1 至 64，单小节不超过 64 拍。',
            lineNumber,
          );
          continue;
        }
        if (data) {
          error(
            'UNSUPPORTED_MID_MEASURE',
            '暂不支持小节中途 MEASURE，不能猜测该方言的拍号含义。',
            lineNumber,
          );
          continue;
        }
        signature = [Number(match[1]), Number(match[2])];
        addEvent(name, lineNumber, signature);
        continue;
      }
      if (['BPMCHANGE', 'SCROLL', 'DELAY'].includes(name)) {
        const min = name === 'BPMCHANGE' ? 1 : name === 'DELAY' ? 0 : -100;
        const max = name === 'BPMCHANGE' ? 1000 : name === 'DELAY' ? 1200 : 100;
        const value = numberWithin(argument, min, max);
        if (value === null)
          error(
            'COMMAND_NUMBER',
            `${name} 数值无效；允许 ${min} 至 ${max}。负 DELAY / 复数 SCROLL 尚未支持。`,
            lineNumber,
          );
        else addEvent(name, lineNumber, value);
        continue;
      }
      error(
        'UNSUPPORTED_COMMAND',
        `尚未支持指令 ${name}，不会静默丢弃。`,
        lineNumber,
      );
      continue;
    }
    if (!current) {
      error(
        'DATA_OUTSIDE_CHART',
        '音符或无法识别的文本不在 START / END 内。',
        lineNumber,
      );
      continue;
    }
    const symbols = content.replace(/[ \t]/g, '');
    if (!/^[0-8,]+$/.test(symbols)) {
      error(
        'NOTE_UNSUPPORTED',
        '音符只支持 0 至 8；9 / 字母等扩展需单独适配。',
        lineNumber,
      );
      continue;
    }
    for (const symbol of symbols) {
      if (symbol === ',') {
        if (++measureCount > TJA_LIMITS.measures) {
          error('MEASURE_LIMIT', '小节数量超过 10000。', lineNumber);
          stopped = true;
          break;
        }
        current.measures.push({
          data,
          signature: [...signature],
          ...(displayMeter && { displayMeter }),
          line: lineNumber,
        });
        displayMeter = undefined;
        data = '';
      } else {
        if (++noteSymbols > TJA_LIMITS.noteSymbols) {
          error('NOTE_LIMIT', '音符符号数超过 200000。', lineNumber);
          stopped = true;
          break;
        }
        data += symbol;
        if (data.length > TJA_LIMITS.lineLength) {
          error('MEASURE_LENGTH_LIMIT', '单小节符号数超过 16384。', lineNumber);
          stopped = true;
          break;
        }
      }
    }
  }
  if (current) error('END_REQUIRED', 'START 缺少对应的 END。');
  if (Object.keys(pendingHeaders).length)
    error('COURSE_WITHOUT_CHART', '末尾难度头字段没有 START / END。');
  if (!courses.length)
    error('COURSE_REQUIRED', '文件必须包含完整的 COURSE / START / END。');
  for (const key of ['TITLE', 'BPM', 'WAVE', 'OFFSET'])
    if (!headers[key]) error('HEADER_REQUIRED', `缺少必要头字段 ${key}。`);
  const waveReference = headers.WAVE ?? '';
  const relative = normalizePackagePath(waveReference);
  const chartPath = options.tjaPath
    ? normalizePackagePath(options.tjaPath)
    : 'chart.tja';
  if (!relative)
    error(
      'WAVE_UNSAFE',
      'WAVE 必须是包内安全相对路径，禁止 URL、绝对路径、目录越界和 Windows 特殊路径。',
    );
  if (!chartPath) error('TJA_PATH_UNSAFE', 'TJA 文件名不是安全包内路径。');
  const parent = chartPath?.includes('/')
    ? chartPath.slice(0, chartPath.lastIndexOf('/') + 1)
    : '';
  const packagePath = relative ? parent + relative : '';
  let matchedSelectedAudio = null;
  if (options.selectedAudioPath !== undefined) {
    const selected = normalizePackagePath(options.selectedAudioPath);
    matchedSelectedAudio = selected !== null && selected === packagePath;
    if (!matchedSelectedAudio)
      error('WAVE_MISMATCH', 'WAVE 未精确匹配本次选中的包内音频路径。');
  } else
    issues.push({
      code: 'AUDIO_NOT_SELECTED',
      message: '仅完成文本及路径预检；未选择音频，尚未验证 WAVE 实际匹配。',
      severity: 'warning',
    });
  result.ok = !issues.some((issue) => issue.severity === 'error');
  if (result.ok)
    result.document = {
      text,
      headers,
      courses,
      wave: { reference: waveReference, packagePath, matchedSelectedAudio },
    };
  return result;
}
function emptyStatistics() {
  return {
    totalCombo: 0,
    notes: { don: 0, kat: 0, donBig: 0, katBig: 0 },
    durationSeconds: 0,
    firstNoteSeconds: null,
    lastNoteSeconds: null,
    noteSpanSeconds: null,
    densityPerSecond: null,
    baselineSpanSeconds: null,
    baselineDensityPerSecond: null,
    bpmRange: [0, 0],
    rolls: [],
    balloons: [],
    maximumScore: null,
    scoreBasis: '',
    scoreIncludesRolls: false,
    rollTotalSeconds: 0,
    densityGraph: Array.from({ length: 100 }, () => ({ don: 0, kat: 0 })),
  };
}
function calculate(course, initialBpm, offset, error, scoreMode) {
  if (
    !Number.isFinite(initialBpm) ||
    initialBpm <= 0 ||
    !Number.isFinite(offset)
  )
    return;
  const statistics = course.statistics;
  let bpm = initialBpm,
    elapsed = 0,
    eventIndex = 0,
    balloonIndex = 0;
  let long = null;
  let gogo = false,
    score = 0;
  let balloonGogo = false;
  let firstObjectOrdinary = null;
  const timedNotes = [];
  // Snack-X 1.1.1 defaults; this is its displayed formula, not a simulator guarantee.
  const scoreInit = Number(course.headers.SCOREINIT || 100);
  const scoreDiff = Number(course.headers.SCOREDIFF || 100);
  const drop = (n) => Math.floor(n / 10) * 10;
  const balloonValues = (course.headers.BALLOON ?? '')
    .split(',')
    .filter(Boolean)
    .map((v) => Number(v.trim()));
  statistics.bpmRange = [bpm, bpm];
  const processEvents = (measureIndex, position) => {
    while (eventIndex < course.events.length) {
      const event = course.events[eventIndex];
      if (event.measureIndex !== measureIndex || event.position !== position)
        break;
      event.timeSeconds = elapsed - offset;
      if (event.command === 'BPMCHANGE') {
        bpm = event.value;
        statistics.bpmRange = [
          Math.min(statistics.bpmRange[0], bpm),
          Math.max(statistics.bpmRange[1], bpm),
        ];
      }
      if (event.command === 'DELAY') elapsed += event.value;
      if (event.command === 'GOGOSTART') gogo = true;
      if (event.command === 'GOGOEND') gogo = false;
      eventIndex++;
    }
  };
  for (let m = 0; m < course.measures.length; m++) {
    const measure = course.measures[m];
    const slots = measure.data.length || 1;
    const beatPerSlot =
      (4 * measure.signature[0]) / measure.signature[1] / slots;
    for (let p = 0; p < slots; p++) {
      processEvents(m, p);
      const symbol = measure.data[p] ?? '0',
        time = elapsed - offset;
      if (symbol !== '0') firstObjectOrdinary ??= '1234'.includes(symbol);
      if ('1234'.includes(symbol)) {
        if (long)
          error(
            'LONG_NOTE_OVERLAP',
            '连打 / 气球结束前出现普通音符。',
            measure.line,
          );
        const field = ['don', 'kat', 'donBig', 'katBig'][Number(symbol) - 1];
        statistics.notes[field]++;
        statistics.totalCombo++;
        timedNotes.push({
          time: elapsed,
          don: symbol === '1' || symbol === '3',
        });
        const combo = statistics.totalCombo;
        const multiplier =
          combo < 10
            ? 0
            : combo < 30
              ? 1
              : combo < 50
                ? 2
                : combo < 100
                  ? 4
                  : 8;
        let points = drop(scoreInit + scoreDiff * multiplier);
        if (gogo) points = drop(points * 1.2);
        score += points * (symbol === '3' || symbol === '4' ? 2 : 1);
        statistics.firstNoteSeconds ??= time;
        statistics.lastNoteSeconds = time;
      } else if ('567'.includes(symbol)) {
        if (long)
          error('LONG_NOTE_NESTED', '连打 / 气球不允许嵌套。', measure.line);
        long = { symbol, time };
        if (symbol === '7') {
          balloonGogo = gogo;
          long.hits = balloonValues[balloonIndex++];
          if (!Number.isInteger(long.hits) || long.hits <= 0)
            error(
              'BALLOON_MISSING',
              '气球音符缺少对应的 BALLOON 打数。',
              measure.line,
            );
        }
      } else if (symbol === '8') {
        if (!long)
          error('LONG_NOTE_END', '8 没有对应的连打 / 气球起点。', measure.line);
        else {
          const durationSeconds = time - long.time;
          if (long.symbol === '7') {
            statistics.balloons.push({ hits: long.hits ?? 0, durationSeconds });
            if (durationSeconds > 0 && (long.hits ?? 0) / durationSeconds <= 60)
              score +=
                ((long.hits ?? 1) - 1) * (balloonGogo ? 360 : 300) +
                (balloonGogo ? 6000 : 5000);
          } else
            statistics.rolls.push({
              kind: long.symbol === '5' ? 'small' : 'big',
              durationSeconds,
            });
          long = null;
        }
      }
      elapsed += (60 / bpm) * beatPerSlot;
    }
    processEvents(m, measure.data.length);
    if (elapsed > TJA_LIMITS.durationSeconds) {
      error(
        'DURATION_LIMIT',
        '谱面时长超过 20 分钟；不会继续生成可用解析结果。',
        measure.line,
      );
      break;
    }
  }
  processEvents(course.measures.length, 0);
  if (elapsed > TJA_LIMITS.durationSeconds)
    error('DURATION_LIMIT', '谱面及延迟累计时长超过 20 分钟。');
  if (long) error('LONG_NOTE_UNTERMINATED', '连打 / 气球缺少结束音符 8。');
  if (balloonIndex !== balloonValues.length)
    error('BALLOON_COUNT', 'BALLOON 打数数量与气球起点数量不一致。');
  statistics.durationSeconds = elapsed;
  statistics.noteSpanSeconds =
    statistics.firstNoteSeconds === null
      ? null
      : statistics.lastNoteSeconds - statistics.firstNoteSeconds;
  statistics.densityPerSecond =
    statistics.noteSpanSeconds !== null && statistics.noteSpanSeconds > 0
      ? statistics.totalCombo / statistics.noteSpanSeconds
      : null;
  // Upstream starts at zero if a roll/balloon precedes the first ordinary note.
  statistics.baselineSpanSeconds =
    statistics.lastNoteSeconds === null
      ? null
      : firstObjectOrdinary
        ? statistics.noteSpanSeconds
        : statistics.lastNoteSeconds + offset;
  statistics.baselineDensityPerSecond =
    statistics.baselineSpanSeconds !== null &&
    statistics.baselineSpanSeconds > 0
      ? statistics.totalCombo / statistics.baselineSpanSeconds
      : null;
  statistics.rollTotalSeconds = statistics.rolls.reduce(
    (sum, roll) => sum + roll.durationSeconds,
    0,
  );
  statistics.scoreIncludesRolls = false;
  statistics.scoreBasis =
    scoreMode && scoreMode !== '2'
      ? `SCOREMODE:${scoreMode} 尚未适配天井分数`
      : `Snack-X 1.1.1 公式${!course.headers.SCOREINIT || !course.headers.SCOREDIFF ? '（缺省参数按上游 100/100）' : ''}；不含连打加分`;
  statistics.maximumScore =
    scoreMode && scoreMode !== '2'
      ? null
      : score + Math.floor(statistics.totalCombo / 100) * 10000;
  for (const note of timedNotes) {
    const bucket = Math.min(
      99,
      Math.floor((note.time / Math.max(elapsed, 0.001)) * 100),
    );
    statistics.densityGraph[bucket][note.don ? 'don' : 'kat']++;
  }
}
