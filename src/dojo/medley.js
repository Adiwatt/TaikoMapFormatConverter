import { compileChart } from '../taiko/compiler.js';
import { rankSongTailSeconds, RANK_SONG_TAIL_MEASURES } from './song-tail.js';
import { courseBody, endsInGogo } from '../tja/normalize.js';
import { validateTja } from '../tja/validate.js';
import { tjaToMalody } from '../formats/malody.js';
export const MEDLEY_SAMPLE_RATE = 48000;
const rounded = (v) => Math.round(v * MEDLEY_SAMPLE_RATE) / MEDLEY_SAMPLE_RATE;
const decimal = (v) => String(Number(v.toFixed(9)));
const clean = (v) => v.replace(/[\r\n\x00-\x1f]/g, ' ');
function lastBefore(values, time, getTime) {
  let low = 0,
    high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (getTime(values[mid]) <= time) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}
/** All offsets are relative to unchanged source audio. Silence avoids clipping early notes. */
export function planMedley(sources, durationsMs) {
  if (sources.length !== 3 || durationsMs.length !== 3)
    throw Error('连打需要三首确定修订。');
  return planTimeline(sources, durationsMs, true);
}
/** Single-song exports keep the original audio and its signed OFFSET. */
export function planSingle(source) {
  return planTimeline([source], [0], false);
}
function planTimeline(sources, durationsMs, medley) {
  let cursor = 0;
  const points = [];
  const bars = [];
  const notes = [];
  const songs = sources.map((source, index) => {
    if (
      medley &&
      (!Number.isFinite(durationsMs[index]) ||
        durationsMs[index] <= 0 ||
        durationsMs[index] > 1200000)
    )
      throw Error('音源时长无效。');
    const course = source.document.courses[0];
    const chart = compileChart(
      course,
      source.document.headers,
      MEDLEY_SAMPLE_RATE,
    );
    const offset = Number(source.document.headers.OFFSET ?? 0);
    const leadSeconds = medley
      ? rounded(
          Math.max(
            2,
            offset + 2,
            -chart.earliestSample / MEDLEY_SAMPLE_RATE + 2,
          ),
        )
      : 0;
    const audioStartSeconds = rounded(cursor + leadSeconds);
    const endSeconds = rounded(
      audioStartSeconds +
        Math.max(
          durationsMs[index] / 1000,
          chart.durationSamples / MEDLEY_SAMPLE_RATE,
        ) +
        (medley ? rankSongTailSeconds(source) : 0),
    );
    const song = {
      startSeconds: cursor,
      audioStartSeconds,
      leadSeconds,
      lengthSeconds: rounded(endSeconds - cursor),
      endSeconds,
    };
    // Explicit song boundary resets all timing and visual states before its chart starts.
    points.push({
      seconds: medley ? cursor : Math.min(0, -offset),
      bpm: Number(source.document.headers.BPM),
      scroll: 1,
      gogo: false,
      visible: true,
      meter: 4,
    });
    for (const segment of chart.segments) {
      const seconds = rounded(audioStartSeconds + segment.startTimeSeconds);
      const barIndex = lastBefore(
        chart.bars,
        segment.startSample,
        (bar) => bar.sample,
      );
      const measure = course.measures[barIndex];
      points.push({
        seconds,
        bpm: segment.bpm,
        scroll: segment.scroll,
        gogo: segment.gogo,
        visible: chart.bars[barIndex]?.visible ?? true,
        meter: measure ? (4 * measure.signature[0]) / measure.signature[1] : 4,
      });
    }
    // Measure and barline changes may occur without a velocity segment boundary.
    chart.bars.forEach((bar, i) => {
      const seconds = rounded(
        audioStartSeconds + bar.sample / MEDLEY_SAMPLE_RATE,
      );
      const segment =
        chart.segments[
          lastBefore(chart.segments, bar.sample, (s) => s.startSample)
        ];
      const measure = course.measures[i];
      bars.push({
        seconds,
        visible: bar.visible,
        meter: (4 * measure.signature[0]) / measure.signature[1],
      });
      points.push({
        seconds,
        bpm: bar.bpm,
        scroll: bar.scroll,
        gogo: segment.gogo,
        visible: bar.visible,
        meter: (4 * measure.signature[0]) / measure.signature[1],
        bar: true,
      });
    });
    // Stop drawing bars after the source chart, including inter-song silence.
    bars.push({
      seconds: rounded(
        audioStartSeconds + chart.durationSamples / MEDLEY_SAMPLE_RATE,
      ),
      visible: false,
      meter: 4,
      end: true,
    });
    for (const note of chart.notes) {
      notes.push({
        ...note,
        seconds: rounded(audioStartSeconds + note.timeSeconds),
        ...(note.endSample !== undefined
          ? {
              endSeconds: rounded(
                audioStartSeconds + note.endSample / MEDLEY_SAMPLE_RATE,
              ),
            }
          : {}),
      });
    }
    cursor = endSeconds;
    return song;
  });
  points.sort((a, b) => a.seconds - b.seconds);
  const timing = [];
  for (const point of points) {
    const previous = timing.at(-1);
    if (previous?.seconds === point.seconds) timing[timing.length - 1] = point;
    else timing.push(point);
  }
  return {
    songs,
    timing,
    bars,
    notes,
    sources,
    medley,
    durationSeconds: cursor,
  };
}
// osu2tja's reverse converter subtracts 15ms for osu's format synchronization.
const osuTime = (seconds) => Math.round(seconds * 1000 - 15);
export function medleyOsu(label, plan, metadata = {}) {
  const title = clean(metadata.title ?? label);
  const artist = clean(metadata.artist ?? '');
  const lines = [
    'osu file format v14',
    '',
    '[General]',
    `AudioFilename: ${clean(metadata.wave ?? 'audio.ogg')}`,
    'AudioLeadIn: 0',
    `PreviewTime: ${metadata.preview ?? -1}`,
    'Countdown: 0',
    'SampleSet: Normal',
    'Mode: 1',
    '',
    '[Metadata]',
    `Title:${title}`,
    `TitleUnicode:${title}`,
    `Artist:${artist}`,
    `ArtistUnicode:${artist}`,
    `Creator:${clean(metadata.creator ?? '')}`,
    `Version:${clean(metadata.version ?? label)}`,
    '',
    '[Difficulty]',
    'HPDrainRate:7',
    'CircleSize:5',
    'OverallDifficulty:8',
    'ApproachRate:5',
    'SliderMultiplier:1.4',
    'SliderTickRate:4',
    '',
    '[Events]',
    ...(metadata.cover ? [`0,0,"${metadata.cover}",0,0`] : []),
    '',
    '[TimingPoints]',
  ];
  let previous;
  for (const point of plan.timing) {
    const time = osuTime(point.seconds);
    const effects = (point.gogo ? 1 : 0) | (point.visible ? 0 : 8);
    if (
      !previous ||
      point.bar ||
      point.bpm !== previous.bpm ||
      point.meter !== previous.meter
    )
      lines.push(
        `${time},${decimal(60000 / point.bpm)},${point.visible ? Math.ceil(point.meter) : 100000},1,0,100,1,${effects}`,
      );
    if (
      !previous ||
      point.bar ||
      point.bpm !== previous.bpm ||
      point.scroll !== previous.scroll ||
      point.gogo !== previous.gogo ||
      point.visible !== previous.visible ||
      point.meter !== previous.meter
    ) {
      // osu's inherited slider velocity cannot represent reverse/zero scrolling.
      const velocity = Math.max(0.1, Math.min(10, Math.abs(point.scroll) || 1));
      lines.push(
        `${time},${decimal(-100 / velocity)},${Math.ceil(point.meter)},1,0,100,0,${effects}`,
      );
    }
    previous = point;
  }
  lines.push('', '[HitObjects]');
  for (const note of plan.notes) {
    const time = osuTime(note.seconds);
    const sound = (note.kind === 'kat' ? 8 : 0) | (note.big ? 4 : 0);
    if (note.kind === 'don' || note.kind === 'kat')
      lines.push(`256,192,${time},1,${sound},0:0:0:0:`);
    else if (note.kind === 'balloon')
      lines.push(`256,192,${time},12,0,${osuTime(note.endSeconds)},0:0:0:0:`);
    else {
      const velocity = Math.max(0.1, Math.min(10, Math.abs(note.scroll) || 1));
      // Duration follows the red/green points at the slider HEAD, even across BPM changes.
      const length =
        ((osuTime(note.endSeconds) - time) * note.bpm * 140 * velocity) / 60000;
      lines.push(
        `256,192,${time},2,${sound},L|${decimal(256 + length)}:192,1,${decimal(length)},0|0,0:0|0:0,0:0:0:0:`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
/** Use the same musical-beat converter as MC import roundtrip verification. */
export function medleyMalody(label, plan, metadata = {}) {
  let document = plan.sources[0].document;
  if (plan.medley) {
    const firstStart =
      plan.songs[0].audioStartSeconds - Number(document.headers.OFFSET);
    const lines = [
      'TITLE:' + clean(label),
      'WAVE:audio.ogg',
      'BPM:' + document.headers.BPM,
      'OFFSET:0',
      'COURSE:Oni',
      'LEVEL:10',
      'BALLOON:' +
        plan.sources
          .flatMap((s) =>
            (s.document.courses[0].headers.BALLOON ?? '')
              .split(',')
              .filter(Boolean),
          )
          .join(','),
      '#START',
      // The stitched audio already starts at zero. Encode its lead-in as
      // hidden beats so Malody does not need a negative fractional BGM offset.
      '#DELAY ' + decimal(firstStart),
    ];
    let end = firstStart;
    for (const [i, source] of plan.sources.entries()) {
      const course = source.document.courses[0];
      const start =
        plan.songs[i].audioStartSeconds -
        Number(source.document.headers.OFFSET);
      if (i) lines.push('#DELAY ' + decimal(Math.max(0, start - end)));
      lines.push(
        '#BPMCHANGE ' + source.document.headers.BPM,
        '#MEASURE 4/4',
        '#SCROLL 1',
        '#BARLINEON',
      );
      lines.push(...courseBody(source.document.text));
      if (endsInGogo(course)) lines.push('#GOGOEND');
      lines.push('#BARLINEOFF', ...Array(RANK_SONG_TAIL_MEASURES).fill(','));
      // Only silence alignment uses absolute time; source note beats remain exact.
      const compiled = compileChart(course, source.document.headers, 1e9);
      end =
        plan.songs[i].audioStartSeconds +
        compiled.durationSamples / 1e9 +
        rankSongTailSeconds(source);
    }
    if (plan.durationSeconds > end + 1e-9)
      lines.push('#DELAY ' + decimal(plan.durationSeconds - end));
    lines.push('#END');
    const parsed = validateTja(
      new TextEncoder().encode(lines.join('\n') + '\n'),
      { encoding: 'utf-8', skipByteLimit: true },
    );
    if (!parsed.ok) throw Error('段位谱面超出 Malody 转换支持范围。');
    document = parsed.document;
  }
  const mc = tjaToMalody(document);
  if (plan.medley) {
    mc.meta.song = { title: clean(label) };
    mc.meta.version = clean(metadata.version ?? label);
  } else if (metadata.version) mc.meta.version = clean(metadata.version);
  if (metadata.cover) {
    mc.meta.cover = metadata.cover;
    mc.meta.background = metadata.cover;
  }
  return JSON.stringify(mc, null, 2) + '\n';
}
