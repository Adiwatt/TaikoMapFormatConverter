import { zipSync } from '../../vendor/fflate.js';
import { encodeShiftJis } from '../tja/shift-jis.js';
import { encodeEditedTja } from '../tja/encoding.js';
import { tjaToMalody } from './malody.js';
import { medleyOsu, planSingle } from '../dojo/medley.js';
import { normalizePackagePath } from '../tja/validate.js';

const utf8 = new TextEncoder();
export const textBytes = (text) => utf8.encode(text);

export const CHART_TARGETS = {
  tja: { label: 'TJA', package: 'zip' },
  mc: { label: 'Malody', package: 'mcz' },
  osu: { label: 'osu!taiko', package: 'osz' },
};

export function nameStem(value) {
  const name = [
    ...value
      .replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, '_')
      .trim()
      .replace(/[. ]+$/g, ''),
  ]
    .slice(0, 88)
    .join('')
    .replace(/[. ]+$/g, '');
  return normalizePackagePath(name) ? name : 'chart';
}

export function pack(entries) {
  const data = Object.create(null);
  for (const { name, bytes } of entries) {
    if (Object.hasOwn(data, name)) throw new Error(`压缩包文件名冲突：${name}`);
    const level = /\.(tja|osu|mc|def|json)$/i.test(name) ? 4 : 0;
    data[name] = [bytes, { level }];
  }
  return zipSync(data);
}

function uniqueName(stem, extension, used) {
  let name = stem + extension;
  for (let index = 2; used.has(name.toLowerCase()); index++) {
    name = `${stem}-${index}${extension}`;
  }
  used.add(name.toLowerCase());
  return name;
}

function uniqueFileName(name, used) {
  const dot = name.lastIndexOf('.');
  return uniqueName(name.slice(0, dot), name.slice(dot), used);
}

export function batchFile(files, name) {
  if (files.length === 1) return files[0];
  const used = new Set();
  const entries = files.map((file) => ({
    ...file,
    name: uniqueFileName(file.name, used),
  }));
  return { name, bytes: pack(entries) };
}

export function chartPackageExtension(targets) {
  const formats = [...targets];
  return formats.length === 1 ? CHART_TARGETS[formats[0]].package : 'zip';
}

export function packChartBatch(outputs, targets, byteLimit) {
  const groups = new Map();
  const missing = new Set();
  for (const { name, bytes, chart } of outputs) {
    const { entry, audio, cover, document } = chart;
    if (!groups.has(entry.id)) {
      const stem = entry.path
        .split('/')
        .at(-1)
        .replace(/\.[^.]+$/, '');
      groups.set(entry.id, {
        stem: nameStem(stem),
        charts: [],
        media: new Map(),
      });
    }
    const group = groups.get(entry.id);
    group.charts.push({ name, bytes });
    if (audio) group.media.set(document.wave.reference, audio.bytes);
    else missing.add(chart.id);
    if (cover) group.media.set(cover.reference, cover.bytes);
  }

  const folders = new Set();
  const entries = [];
  for (const { stem, charts, media } of groups.values()) {
    const prefix = groups.size === 1 ? '' : `${uniqueName(stem, '', folders)}/`;
    const reserved = new Set();
    for (const [name, bytes] of media) {
      reserved.add(name.split('/')[0].toLowerCase());
      entries.push({ name: prefix + name, bytes });
    }
    for (const chart of charts) {
      entries.push({
        name: prefix + uniqueFileName(chart.name, reserved),
        bytes: chart.bytes,
      });
    }
  }
  const size = entries.reduce((total, entry) => total + entry.bytes.length, 0);
  if (size > byteLimit) throw new Error('本次导出超过容量上限，请分批处理。');
  const extension = chartPackageExtension(targets);
  return {
    name: `谱面导出.${extension}`,
    bytes: pack(entries),
    missingAudio: missing.size,
  };
}

export function tjaBytes(text, encoding) {
  if (encoding === 'shift_jis') return encodeShiftJis(text);
  return textBytes(encoding === 'utf-8-bom' ? `\uFEFF${text}` : text);
}

export function exportChart(chart, target, { encoding }) {
  const { document, course, cover } = chart;
  const { TITLE, ARTIST, MAKER, AUTHOR, DEMOSTART, WAVE } = document.headers;
  const basename = chart.entry.path
    .split('/')
    .at(-1)
    .replace(/\.[^.]+$/, '');
  const stem = nameStem(
    chart.separateCourse ? `${basename}-${course.difficulty}` : basename,
  );
  const selectedEncoding =
    encoding === 'source'
      ? chart.hasBom
        ? 'utf-8-bom'
        : chart.sourceEncoding
      : encoding;
  let bytes;
  if (target === 'tja') {
    if (
      chart.type === target &&
      !chart.edited &&
      !chart.separateCourse &&
      encoding === 'source'
    ) {
      bytes = chart.entry.bytes;
    } else {
      const text =
        chart.type === 'osu' && cover && !document.headers.COVER
          ? `COVER:${cover.reference}\n${chart.text}`
          : chart.text;
      const output = text.endsWith('\n') ? text : `${text}\n`;
      bytes =
        chart.type === 'tja' && encoding === 'source'
          ? encodeEditedTja(output, chart.entry.bytes, chart.sourceEncoding)
          : tjaBytes(output, selectedEncoding);
    }
  } else if (chart.type === target && !chart.edited) {
    bytes = chart.entry.bytes;
  } else if (target === 'mc') {
    const mc = tjaToMalody(document);
    if (cover) {
      mc.meta.cover = cover.reference;
      mc.meta.background = cover.reference;
    }
    bytes = textBytes(JSON.stringify(mc, null, 2) + '\n');
  } else {
    const demostart = Number(DEMOSTART);
    bytes = textBytes(
      medleyOsu(TITLE, planSingle({ document }), {
        version: `${course.difficulty} Lv.${course.level}`,
        wave: WAVE,
        artist: ARTIST,
        creator: MAKER || AUTHOR,
        preview:
          demostart > 0 ? Math.max(0, Math.round(demostart * 1000 - 15)) : -1,
        cover: cover?.reference,
      }),
    );
  }
  return { name: `${stem}.${target}`, bytes };
}
