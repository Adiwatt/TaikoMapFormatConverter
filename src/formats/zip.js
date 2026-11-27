import { Unzip, UnzipInflate } from '../../vendor/fflate.js';
import {
  AUDIO_EXTENSION,
  CHART_EXTENSION,
  IMAGE_EXTENSION,
  UPLOAD_LIMITS,
} from './file-types.js';
import { normalizePackagePath } from '../tja/validate.js';
/** Extract local files in chunks and verify actual sizes and CRCs. */
export function extractZip(input) {
  // Inspect central flags before inflating; fflate does not implement encrypted ZIPs.
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  let end = -1;
  for (let i = input.length - 22; i >= Math.max(0, input.length - 65557); i--) {
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === input.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('ZIP 目录损坏或格式不支持。');
  const count = view.getUint16(end + 10, true),
    start = view.getUint32(end + 16, true);
  if (
    view.getUint16(end + 4, true) ||
    view.getUint16(end + 6, true) ||
    view.getUint16(end + 8, true) !== count ||
    count > UPLOAD_LIMITS.entries ||
    start >= end
  )
    throw new Error('ZIP 分卷、ZIP64 或超限条目不支持。');
  let cursor = start;
  let expanded = 0;
  const expected = new Map();
  const identities = new Set();
  const decode = new TextDecoder('utf-8', { fatal: true });
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error('ZIP 目录损坏。');
    const flags = view.getUint16(cursor + 8, true),
      method = view.getUint16(cursor + 10, true);
    const size = view.getUint32(cursor + 24, true),
      nameLength = view.getUint16(cursor + 28, true);
    const next =
      cursor +
      46 +
      nameLength +
      view.getUint16(cursor + 30, true) +
      view.getUint16(cursor + 32, true);
    const local = view.getUint32(cursor + 42, true);
    if (
      next > end ||
      local + 30 > start ||
      view.getUint32(local, true) !== 0x04034b50 ||
      flags & 0x41 ||
      view.getUint16(local + 6, true) & 0x41 ||
      ![0, 8].includes(method) ||
      size === 0xffffffff
    )
      throw new Error('不支持加密 ZIP、ZIP64 或此压缩方式。');
    const rawName = input.subarray(cursor + 46, cursor + 46 + nameLength);
    // Require Unicode (or ASCII) paths; ambiguous legacy codepages must be repacked.
    const name = decode.decode(rawName);
    const directory = name.endsWith('/'),
      path = normalizePackagePath(directory ? name.slice(0, -1) : name);
    if (
      !path ||
      (!directory && /\.(zip|mcz|osz|rar|7z|tar|gz|bz2|xz)$/i.test(path))
    )
      throw new Error('ZIP 含不安全路径或嵌套压缩包。');
    if (expected.has(name) || identities.has(path.toLowerCase()))
      throw new Error('ZIP 含重复文件名。');
    identities.add(path.toLowerCase());
    const mode = view.getUint32(cursor + 38, true) >>> 16;
    if ((mode & 0xf000) === 0xa000) throw new Error('ZIP 不支持符号链接。');
    expected.set(name, { size, crc: view.getUint32(cursor + 16, true) });
    expanded += size;
    if (expanded > UPLOAD_LIMITS.expandedBytes)
      throw new Error('ZIP 解压后超过大小上限。');
    cursor = next;
  }
  if (cursor !== end) throw new Error('ZIP 目录含不支持的扩展。');
  let entries = 0,
    finished = 0;
  let failure;
  const files = [],
    seen = new Set();
  const unzip = new Unzip((file) => {
    if (
      ++entries > UPLOAD_LIMITS.entries ||
      seen.has(file.name) ||
      !expected.has(file.name)
    )
      throw new Error('ZIP 条目异常或超过 200 项。');
    seen.add(file.name);
    const path = normalizePackagePath(
      file.name.endsWith('/') ? file.name.slice(0, -1) : file.name,
    );
    const relevant =
      CHART_EXTENSION.test(path) ||
      AUDIO_EXTENSION.test(path) ||
      IMAGE_EXTENSION.test(path);
    const declared = expected.get(file.name);
    let size = 0,
      crc = 0xffffffff;
    const chunks = [];
    file.ondata = (error, chunk, final) => {
      if (failure) return;
      if (error) {
        failure = new Error('ZIP 文件损坏或解压失败。');
        return;
      }
      size += chunk.length;
      if (size > declared.size) {
        failure = new Error('ZIP 文件超出声明大小。');
        return;
      }
      for (const byte of chunk)
        crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
      if (relevant) chunks.push(chunk);
      if (final) {
        finished++;
        if (
          declared.size !== size ||
          declared.crc !== (crc ^ 0xffffffff) >>> 0
        ) {
          failure = new Error('ZIP 文件大小或 CRC 校验失败。');
          return;
        }
        if (relevant) {
          const bytes = new Uint8Array(size);
          let position = 0;
          for (const part of chunks) {
            bytes.set(part, position);
            position += part.length;
          }
          files.push({ path, bytes });
        }
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  // A compressed chunk can inflate substantially; 4 KiB bounds transient allocations.
  for (let offset = 0; offset < input.length; offset += 4096) {
    unzip.push(
      input.subarray(offset, offset + 4096),
      offset + 4096 >= input.length,
    );
    if (failure) throw failure;
  }
  if (finished !== count || seen.size !== count)
    throw new Error('ZIP 文件未完整解压。');
  return files;
}
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
