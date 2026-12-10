// Minimal ZIP reader for stored and deflate entries with strict bounds.
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < CRC_TABLE.length; i++) {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  CRC_TABLE[i] = value >>> 0;
}

function crc32(buf) {
  let value = 0xffffffff;
  for (const byte of buf) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function ensureRange(buf, offset, length, message) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > buf.length) {
    throw new Error(message || 'ZIP 结构超出文件范围');
  }
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue;
    ensureRange(buf, i, 22, 'ZIP 结尾记录不完整');
    const commentLength = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLength === buf.length) return i;
  }
  throw new Error('不是有效的 ZIP：找不到中央目录结尾');
}

export function listZip(buf) {
  const eocd = findEocd(buf);
  const disk = buf.readUInt16LE(eocd + 4);
  const directoryDisk = buf.readUInt16LE(eocd + 6);
  const diskCount = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const directorySize = buf.readUInt32LE(eocd + 12);
  const directoryOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || directoryDisk !== 0 || diskCount !== count) throw new Error('不支持分卷 ZIP');
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new Error('不支持 ZIP64');
  ensureRange(buf, directoryOffset, directorySize, 'ZIP 中央目录超出文件范围');
  if (directoryOffset + directorySize > eocd) throw new Error('ZIP 中央目录位置非法');

  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    ensureRange(buf, offset, 46, 'ZIP 中央目录条目不完整');
    if (buf.readUInt32LE(offset) !== CEN_SIG) throw new Error('ZIP 中央目录损坏（第 ' + (index + 1) + ' 项）');
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const crc32 = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const startDisk = buf.readUInt16LE(offset + 34);
    const localOffset = buf.readUInt32LE(offset + 42);
    const unixMode = (buf.readUInt32LE(offset + 38) >>> 16) & 0xf000;
    const entryLength = 46 + nameLength + extraLength + commentLength;
    ensureRange(buf, offset, entryLength, 'ZIP 中央目录字段不完整');
    if (startDisk !== 0) throw new Error('不支持分卷 ZIP 条目');
    if ((flags & 1) !== 0) throw new Error('不支持加密 ZIP 条目');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('不支持 ZIP64 条目');
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (!name || name.includes('\\') || name.includes(':') || name.includes('\0') || name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) throw new Error('ZIP 路径不安全');
    if (unixMode === 0xa000) throw new Error('ZIP 不接受符号链接');
    entries.push({ name, flags, method, crc32, compSize: compressedSize, uncompSize: uncompressedSize, locOffset: localOffset });
    offset += entryLength;
  }
  if (offset !== directoryOffset + directorySize) throw new Error('ZIP 中央目录大小不匹配');
  return entries;
}

export function readZipEntry(buf, entry, maxOutputLength) {
  ensureRange(buf, entry.locOffset, 30, 'ZIP 本地文件头不完整');
  if (buf.readUInt32LE(entry.locOffset) !== LOC_SIG) throw new Error('ZIP 本地文件头损坏: ' + entry.name);
  const flags = buf.readUInt16LE(entry.locOffset + 6);
  const method = buf.readUInt16LE(entry.locOffset + 8);
  const localCrc = buf.readUInt32LE(entry.locOffset + 14);
  const localCompressedSize = buf.readUInt32LE(entry.locOffset + 18);
  const localUncompressedSize = buf.readUInt32LE(entry.locOffset + 22);
  const nameLength = buf.readUInt16LE(entry.locOffset + 26);
  const extraLength = buf.readUInt16LE(entry.locOffset + 28);
  if ((flags & 1) !== 0 || method !== entry.method || (flags & 0x809) !== (entry.flags & 0x809)) throw new Error('ZIP 本地文件头与中央目录不匹配: ' + entry.name);
  if ((flags & 8) === 0 && (localCrc !== entry.crc32 || localCompressedSize !== entry.compSize || localUncompressedSize !== entry.uncompSize)) {
    throw new Error('ZIP 本地文件头大小或校验值不匹配: ' + entry.name);
  }
  const localNameEnd = entry.locOffset + 30 + nameLength;
  ensureRange(buf, entry.locOffset + 30, nameLength + extraLength, 'ZIP 本地文件头字段不完整');
  const localName = buf.toString('utf8', entry.locOffset + 30, localNameEnd);
  if (localName !== entry.name) throw new Error('ZIP 本地文件名与中央目录不匹配: ' + entry.name);
  const dataStart = entry.locOffset + 30 + nameLength + extraLength;
  ensureRange(buf, dataStart, entry.compSize, 'ZIP 压缩数据不完整: ' + entry.name);
  const compressed = buf.subarray(dataStart, dataStart + entry.compSize);
  let output;
  if (entry.method === 0) output = Buffer.from(compressed);
  else if (entry.method === 8) {
    output = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, maxOutputLength || entry.uncompSize + 1) });
  } else throw new Error('不支持的压缩方式 ' + entry.method + ': ' + entry.name);
  if (output.length !== entry.uncompSize) throw new Error('ZIP 条目大小校验失败: ' + entry.name);
  if (crc32(output) !== entry.crc32) throw new Error('ZIP 条目 CRC 校验失败: ' + entry.name);
  return output;
}

export function unzipToMap(buf, limits) {
  const options = Object.assign({ maxFiles: 32, maxEntrySize: 64 * 1024 * 1024, maxTotalSize: 96 * 1024 * 1024 }, limits || {});
  const map = new Map();
  const entries = listZip(buf);
  if (entries.length > options.maxFiles) throw new Error('ZIP 文件数超过限制（' + options.maxFiles + '）');
  let total = 0;
  for (const entry of entries) {
    if (!entry.name || map.has(entry.name)) throw new Error('ZIP 条目名称为空或重复: ' + entry.name);
    if (entry.name.endsWith('/')) continue;
    if (entry.uncompSize > options.maxEntrySize) throw new Error('ZIP 条目过大: ' + entry.name);
    total += entry.uncompSize;
    if (total > options.maxTotalSize) throw new Error('ZIP 解压后总大小超过限制');
    map.set(entry.name, readZipEntry(buf, entry, options.maxEntrySize + 1));
  }
  return map;
}
