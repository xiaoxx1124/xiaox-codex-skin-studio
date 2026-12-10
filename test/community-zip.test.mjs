import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { listZip, unzipToMap } from '../src/community-zip.mjs';

function checksum(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}

function makeZip(items) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name, 'utf8');
    const data = Buffer.from(item.data, 'utf8');
    const compressed = item.method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = checksum(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(item.method || 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(item.method || 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

test('读取 ZIP stored 和 deflate 文件', () => {
  const zip = makeZip([
    { name: 'a.txt', data: 'plain' },
    { name: 'b.txt', data: 'compressed '.repeat(20), method: 8 },
  ]);
  assert.equal(listZip(zip).length, 2);
  const files = unzipToMap(zip);
  assert.equal(files.get('a.txt').toString(), 'plain');
  assert.equal(files.get('b.txt').toString(), 'compressed '.repeat(20));
});

test('拒绝重复文件名和超出文件边界的中央目录', () => {
  assert.throws(() => unzipToMap(makeZip([
    { name: 'same.txt', data: 'one' },
    { name: 'same.txt', data: 'two' },
  ])), /重复/);

  const broken = makeZip([{ name: 'a.txt', data: 'x' }]);
  broken.writeUInt32LE(0xffffff00, broken.length - 6);
  assert.throws(() => listZip(broken), /超出文件范围|位置非法/);
});

test('解压体积上限生效', () => {
  const zip = makeZip([{ name: 'large.txt', data: 'x'.repeat(100) }]);
  assert.throws(() => unzipToMap(zip, { maxEntrySize: 10 }), /条目过大/);
});
