import { convertChart } from './osu.js';
import { extractZip } from './zip.js';
import {
  ARCHIVE_EXTENSION,
  AUDIO_EXTENSION,
  CHART_EXTENSION,
  IMAGE_EXTENSION,
  UPLOAD_LIMITS,
  extension,
} from './file-types.js';
import { detectTjaEncoding } from '../tja/encoding.js';
import {
  normalizePackagePath,
  TJA_LIMITS,
  validateTja,
} from '../tja/validate.js';

const encode = new TextEncoder();
const filename = (path) => path.split('/').at(-1);
const identify = (path) => path.normalize('NFC').toLowerCase();
const zipSignature = (bytes) =>
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));

export async function readFiles(files, nextId, remainingBytes, progress) {
  const entries = [];
  const errors = [];
  for (const [index, file] of files.entries()) {
    progress(index + 1, files.length);
    try {
      const path = normalizePackagePath(file.webkitRelativePath || file.name);
      if (!path) throw new Error('文件名无法用作安全的相对路径。');
      const type = extension(path);
      const media = AUDIO_EXTENSION.test(path) || IMAGE_EXTENSION.test(path);
      if (
        !ARCHIVE_EXTENSION.test(path) &&
        !CHART_EXTENSION.test(path) &&
        !media
      ) {
        throw new Error('不支持此文件格式。');
      }
      if (!file.size) throw new Error('文件为空。');
      if (file.size > UPLOAD_LIMITS.zipBytes)
        throw new Error('文件超过 100 MiB。');
      if (file.size > remainingBytes)
        throw new Error('已导入的文件超过容量上限。');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const group = nextId();
      const compressed =
        ARCHIVE_EXTENSION.test(path) || (type === 'osu' && zipSignature(bytes));
      const loaded = compressed
        ? extractZip(bytes).map((item) => ({ ...item, group, archive: path }))
        : [{ path, bytes, group: null }];
      if (!loaded.length) throw new Error('压缩包里没有可用的谱面或音源。');
      const size = loaded.reduce((sum, item) => sum + item.bytes.length, 0);
      if (size > remainingBytes) throw new Error('已导入的文件超过容量上限。');
      remainingBytes -= size;
      entries.push(...loaded.map((item) => ({ ...item, id: nextId() })));
    } catch (error) {
      errors.push({ path: file.name, message: error.message });
    }
  }
  return { entries, errors };
}

function matchingAsset(assets, source, path, relative) {
  const reference = normalizePackagePath(path);
  if (!reference) return null;
  const choose = (entries, key) =>
    entries.filter(
      (entry) => identify(key(entry.path)) === identify(key(relative)),
    );
  const scoped = assets.filter((entry) => entry.group === source.group);
  const loose =
    source.group === null ? [] : assets.filter((entry) => entry.group === null);
  for (const [entries, key] of [
    [scoped, String],
    [scoped, filename],
    [loose, String],
    [loose, filename],
  ]) {
    const found = choose(entries, key);
    if (found.length) return found.length === 1 ? found[0] : null;
  }
  return null;
}

function splitTja(text) {
  const lines = text.split(/\r\n?|\n/);
  const starts = [];
  lines.forEach((line, index) => {
    if (/^[ \t]*COURSE:/i.test(line)) starts.push(index);
  });
  if (!starts.length) return [{ lines, offset: 0, prefixLength: lines.length }];
  const prefixLength = starts[0];
  const prefix = lines.slice(0, prefixLength);
  return starts.map((start, index) => ({
    lines: [
      ...prefix,
      ...lines.slice(start, starts[index + 1] ?? lines.length),
    ],
    offset: start - prefixLength,
    prefixLength,
  }));
}

export function readCharts(entries) {
  const charts = [];
  const errors = [];
  for (const entry of entries.filter(({ path }) =>
    CHART_EXTENSION.test(path),
  )) {
    const { path, bytes } = entry;
    const label = entry.archive ? `${entry.archive} / ${path}` : path;
    try {
      if (bytes.length > TJA_LIMITS.bytes)
        throw new Error('谱面文件超过 2 MiB。');
      const type = extension(path);
      const sourceEncoding =
        type === 'tja' ? detectTjaEncoding(bytes) : 'utf-8';
      if (!sourceEncoding)
        throw new Error('文件不是有效的 UTF-8 或 Shift-JIS。');
      const original = new TextDecoder(sourceEncoding, { fatal: true }).decode(
        bytes,
      );
      const converted =
        type === 'tja'
          ? original
          : new TextDecoder().decode(convertChart(path, bytes).bytes);
      const parts = splitTja(converted);
      for (const [index, part] of parts.entries()) {
        const raw = part.lines.join('\n');
        const defaults = [];
        if (!/^[ \t]*OFFSET:/im.test(raw)) defaults.push('OFFSET:0');
        if (!/^[ \t]*COURSE:/im.test(raw)) defaults.push('COURSE:Oni');
        const text = [...defaults, raw].join('\n');
        const result = validateTja(encode.encode(text), {
          encoding: 'utf-8',
          tjaPath: path,
          ignoreUnsupportedHeaders: true,
        });
        if (!result.ok) {
          const difficulty = /^[ \t]*COURSE:([^\r\n]*)/im.exec(raw)?.[1].trim();
          const issues = result.issues
            .filter((issue) => issue.severity === 'error')
            .map((issue) => {
              const local = issue.line - defaults.length;
              const originalLine =
                local > part.prefixLength ? local + part.offset : local;
              return type === 'tja' && originalLine > 0
                ? `第 ${originalLine} 行：${issue.message}`
                : issue.message;
            });
          errors.push({
            path: difficulty ? `${label}（${difficulty}）` : label,
            message: issues.join(' '),
          });
          continue;
        }
        charts.push({
          id: `${entry.id}-${index}`,
          entry,
          label,
          type,
          sourceEncoding,
          original,
          text,
          hasBom: bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
          course: result.document.courses[0],
          document: result.document,
          separateCourse: parts.length > 1,
        });
      }
    } catch (error) {
      errors.push({
        path: label,
        message:
          error.message === 'Unsupported or invalid chart'
            ? '谱面格式、时间点或音符超出转换范围。'
            : error.message,
      });
    }
  }
  return { charts, errors };
}

export function matchMedia(charts, entries) {
  const audio = entries.filter(({ path }) => AUDIO_EXTENSION.test(path));
  const images = entries.filter(({ path }) => IMAGE_EXTENSION.test(path));
  return charts.map((chart) => {
    const { entry, document } = chart;
    const { reference, packagePath } = document.wave;
    const sound = matchingAsset(audio, entry, reference, packagePath);
    const relative = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
    const cover =
      document.headers.COVER ??
      (chart.type === 'osu'
        ? /^\s*0,0,"([^"]+)",/m.exec(chart.original)?.[1]
        : undefined);
    const coverPath = cover && normalizePackagePath(cover);
    const artwork =
      coverPath &&
      matchingAsset(images, entry, coverPath, relative + coverPath);
    return {
      ...chart,
      audio: sound,
      cover: artwork ? { ...artwork, reference: coverPath } : null,
    };
  });
}
