import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MPQ_FILE_IMPLODE = 0x00000100;
const MPQ_FILE_COMPRESS = 0x00000200;
const MPQ_FILE_ENCRYPTED = 0x00010000;
const MPQ_FILE_FIX_KEY = 0x00020000;
const MPQ_FILE_SINGLE_UNIT = 0x01000000;
const MPQ_FILE_EXISTS = 0x80000000;

function makeCryptTable() {
  const table = new Uint32Array(0x500);
  let seed = 0x00100001;
  for (let i = 0; i < 0x100; i++) {
    for (let j = i; j < 0x500; j += 0x100) {
      seed = (seed * 125 + 3) % 0x2aaaab;
      const temp1 = (seed & 0xffff) << 16;
      seed = (seed * 125 + 3) % 0x2aaaab;
      const temp2 = seed & 0xffff;
      table[j] = (temp1 | temp2) >>> 0;
    }
  }
  return table;
}

const cryptTable = makeCryptTable();

export function hashString(str, type) {
  let seed1 = 0x7fed7fed >>> 0;
  let seed2 = 0xeeeeeeee >>> 0;
  const upper = str.toUpperCase().replace(/\//g, '\\');
  for (let i = 0; i < upper.length; i++) {
    const ch = upper.charCodeAt(i) & 0xff;
    seed1 = (cryptTable[(type << 8) + ch] ^ ((seed1 + seed2) >>> 0)) >>> 0;
    seed2 = (ch + seed1 + seed2 + ((seed2 << 5) >>> 0) + 3) >>> 0;
  }
  return seed1 >>> 0;
}

function decryptDwordsWithSeed(buffer, seed1Initial) {
  let seed1 = seed1Initial >>> 0;
  let seed2 = 0xeeeeeeee >>> 0;
  const out = Buffer.alloc(buffer.length);
  const dwordLen = buffer.length - (buffer.length % 4);
  for (let off = 0; off < dwordLen; off += 4) {
    seed2 = (seed2 + cryptTable[0x400 + (seed1 & 0xff)]) >>> 0;
    const enc = buffer.readUInt32LE(off);
    const val = (enc ^ ((seed1 + seed2) >>> 0)) >>> 0;
    out.writeUInt32LE(val, off);
    seed1 = ((((~seed1) << 21) >>> 0) + 0x11111111 | (seed1 >>> 11)) >>> 0;
    seed2 = (val + seed2 + ((seed2 << 5) >>> 0) + 3) >>> 0;
  }
  if (dwordLen < buffer.length) {
    buffer.copy(out, dwordLen, dwordLen);
  }
  return out;
}

function encryptDwordsWithSeed(buffer, seed1Initial) {
  let seed1 = seed1Initial >>> 0;
  let seed2 = 0xeeeeeeee >>> 0;
  const out = Buffer.alloc(buffer.length);
  const dwordLen = buffer.length - (buffer.length % 4);
  for (let off = 0; off < dwordLen; off += 4) {
    seed2 = (seed2 + cryptTable[0x400 + (seed1 & 0xff)]) >>> 0;
    const plain = buffer.readUInt32LE(off);
    const enc = (plain ^ ((seed1 + seed2) >>> 0)) >>> 0;
    out.writeUInt32LE(enc, off);
    seed1 = ((((~seed1) << 21) >>> 0) + 0x11111111 | (seed1 >>> 11)) >>> 0;
    seed2 = (plain + seed2 + ((seed2 << 5) >>> 0) + 3) >>> 0;
  }
  if (dwordLen < buffer.length) {
    buffer.copy(out, dwordLen, dwordLen);
  }
  return out;
}

function cryptTableDwords(buffer, key, mode) {
  const seed = hashString(key, 3);
  return mode === 'encrypt'
    ? encryptDwordsWithSeed(buffer, seed)
    : decryptDwordsWithSeed(buffer, seed);
}

function findMpqOffset(buffer) {
  for (let i = 0; i <= buffer.length - 4; i++) {
    if (buffer[i] === 0x4d && buffer[i + 1] === 0x50 && buffer[i + 2] === 0x51 && buffer[i + 3] === 0x1a) {
      return i;
    }
  }
  throw new Error('MPQ header not found');
}

function baseNameForKey(fileName) {
  const normalized = fileName.replace(/\//g, '\\');
  return normalized.slice(normalized.lastIndexOf('\\') + 1);
}

function mpqFileKey(fileName, block) {
  let key = hashString(baseNameForKey(fileName), 3);
  if (block.flags & MPQ_FILE_FIX_KEY) {
    key = ((key + block.filePos) ^ block.fSize) >>> 0;
  }
  return key >>> 0;
}

function parseTables(buffer, mpqOffset, header) {
  const hashStart = mpqOffset + header.hashTableOffset;
  const blockStart = mpqOffset + header.blockTableOffset;
  const hashRaw = buffer.subarray(hashStart, hashStart + header.hashTableEntries * 16);
  const blockRaw = buffer.subarray(blockStart, blockStart + header.blockTableEntries * 16);
  const hashDec = cryptTableDwords(hashRaw, '(hash table)', 'decrypt');
  const blockDec = cryptTableDwords(blockRaw, '(block table)', 'decrypt');

  const hashEntries = [];
  for (let i = 0; i < header.hashTableEntries; i++) {
    const off = i * 16;
    hashEntries.push({
      i,
      name1: hashDec.readUInt32LE(off),
      name2: hashDec.readUInt32LE(off + 4),
      locale: hashDec.readUInt16LE(off + 8),
      platform: hashDec.readUInt16LE(off + 10),
      blockIndex: hashDec.readUInt32LE(off + 12),
    });
  }

  const blockEntries = [];
  for (let i = 0; i < header.blockTableEntries; i++) {
    const off = i * 16;
    blockEntries.push({
      i,
      filePos: blockDec.readUInt32LE(off),
      cSize: blockDec.readUInt32LE(off + 4),
      fSize: blockDec.readUInt32LE(off + 8),
      flags: blockDec.readUInt32LE(off + 12),
    });
  }

  return { hashEntries, blockEntries };
}

function compressSector(data) {
  const compressed = zlib.deflateSync(data, { level: 9 });
  const withMethod = Buffer.concat([Buffer.from([0x02]), compressed]);
  return withMethod.length < data.length ? withMethod : Buffer.from(data);
}

function buildFileData(fileName, data, oldBlock, sectorSizeShift) {
  let flags = oldBlock.flags;
  flags &= ~MPQ_FILE_IMPLODE;
  flags |= MPQ_FILE_COMPRESS | MPQ_FILE_EXISTS;
  flags &= ~MPQ_FILE_ENCRYPTED;
  flags &= ~MPQ_FILE_FIX_KEY;
  flags &= ~MPQ_FILE_SINGLE_UNIT;

  const sectorSize = 512 << sectorSizeShift;
  const sectorCount = Math.ceil(data.length / sectorSize) || 1;
  const offsetTableSize = (sectorCount + 1) * 4;
  const sectors = [];
  let cursor = offsetTableSize;
  const offsets = [cursor];
  for (let i = 0; i < sectorCount; i++) {
    const start = i * sectorSize;
    const sector = data.subarray(start, Math.min(start + sectorSize, data.length));
    const encoded = compressSector(sector);
    sectors.push(encoded);
    cursor += encoded.length;
    offsets.push(cursor);
  }

  const offsetTable = Buffer.alloc(offsetTableSize);
  offsets.forEach((value, i) => offsetTable.writeUInt32LE(value, i * 4));
  const encodedData = Buffer.concat([offsetTable, ...sectors]);
  return {
    encodedData,
    block: {
      filePos: 0,
      cSize: encodedData.length,
      fSize: data.length,
      flags,
    },
  };
}

function align512(value) {
  return (value + 511) & ~511;
}

export class MpqArchive {
  constructor(filePath) {
    this.filePath = filePath;
    this.buffer = fs.readFileSync(filePath);
    this.mpqOffset = findMpqOffset(this.buffer);
    const o = this.mpqOffset;
    this.header = {
      headerSize: this.buffer.readUInt32LE(o + 4),
      archiveSize: this.buffer.readUInt32LE(o + 8),
      formatVersion: this.buffer.readUInt16LE(o + 12),
      sectorSizeShift: this.buffer.readUInt16LE(o + 14),
      hashTableOffset: this.buffer.readUInt32LE(o + 16),
      blockTableOffset: this.buffer.readUInt32LE(o + 20),
      hashTableEntries: this.buffer.readUInt32LE(o + 24),
      blockTableEntries: this.buffer.readUInt32LE(o + 28),
    };
    if (this.header.formatVersion !== 0 || this.header.headerSize !== 32) {
      throw new Error(`Unsupported MPQ header: version ${this.header.formatVersion}, size ${this.header.headerSize}`);
    }
    const tables = parseTables(this.buffer, this.mpqOffset, this.header);
    this.hashEntries = tables.hashEntries;
    this.blockEntries = tables.blockEntries;
  }

  lookup(fileName) {
    const h0 = hashString(fileName, 0);
    const h1 = hashString(fileName, 1);
    const h2 = hashString(fileName, 2);
    const count = this.header.hashTableEntries;
    const start = h0 & (count - 1);
    for (let k = 0; k < count; k++) {
      const entry = this.hashEntries[(start + k) & (count - 1)];
      if (entry.blockIndex === 0xffffffff) return null;
      if (entry.blockIndex !== 0xfffffffe && entry.name1 === h1 && entry.name2 === h2) {
        return { hash: entry, block: this.blockEntries[entry.blockIndex] };
      }
    }
    return null;
  }

  readFile(fileName) {
    const hit = this.lookup(fileName);
    if (!hit) throw new Error(`File not found in MPQ: ${fileName}`);
    const block = hit.block;
    let raw = Buffer.from(this.buffer.subarray(
      this.mpqOffset + block.filePos,
      this.mpqOffset + block.filePos + block.cSize,
    ));
    const encrypted = Boolean(block.flags & MPQ_FILE_ENCRYPTED);
    const compressed = Boolean(block.flags & MPQ_FILE_COMPRESS);
    const singleUnit = Boolean(block.flags & MPQ_FILE_SINGLE_UNIT);
    const key = encrypted ? mpqFileKey(fileName, block) : 0;

    if (singleUnit) {
      if (encrypted) raw = decryptDwordsWithSeed(raw, key);
      if (!compressed || raw.length === block.fSize) return raw.subarray(0, block.fSize);
      const method = raw[0];
      if (method === 0x02) return zlib.inflateSync(raw.subarray(1));
      throw new Error(`Unsupported single-unit compression method ${method} in ${fileName}`);
    }

    const sectorSize = 512 << this.header.sectorSizeShift;
    const sectorCount = Math.ceil(block.fSize / sectorSize);
    let offsetTable = raw.subarray(0, (sectorCount + 1) * 4);
    if (encrypted) offsetTable = decryptDwordsWithSeed(offsetTable, (key - 1) >>> 0);

    const offsets = [];
    for (let i = 0; i < sectorCount + 1; i++) offsets.push(offsetTable.readUInt32LE(i * 4));

    const chunks = [];
    for (let i = 0; i < sectorCount; i++) {
      const expected = Math.min(sectorSize, block.fSize - i * sectorSize);
      let sector = raw.subarray(offsets[i], offsets[i + 1]);
      if (encrypted) sector = decryptDwordsWithSeed(sector, (key + i) >>> 0);
      if (compressed && sector.length < expected) {
        const method = sector[0];
        if (method === 0x02) {
          sector = zlib.inflateSync(sector.subarray(1));
        } else {
          throw new Error(`Unsupported compression method ${method} in ${fileName}`);
        }
      }
      chunks.push(sector.subarray(0, expected));
    }
    return Buffer.concat(chunks, block.fSize);
  }

  listFiles() {
    return this.readFile('(listfile)').toString('utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  }

  extractAll(targetDir) {
    fs.mkdirSync(targetDir, { recursive: true });
    const files = this.listFiles();
    for (const fileName of files) {
      const outPath = path.join(targetDir, fileName.replace(/\\/g, path.sep));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, this.readFile(fileName));
    }
    return files;
  }

  writeUpdated(outputPath, replacements) {
    const normalized = new Map([...replacements.entries()].map(([name, data]) => [name.replace(/\//g, '\\'), Buffer.from(data)]));
    for (const fileName of normalized.keys()) {
      if (!this.lookup(fileName)) throw new Error(`Cannot replace missing MPQ file: ${fileName}`);
    }

    const changedBlocks = new Map();
    const appended = [];
    let cursor = this.header.hashTableOffset;

    for (const [fileName, data] of normalized) {
      const hit = this.lookup(fileName);
      const built = buildFileData(fileName, data, hit.block, this.header.sectorSizeShift);
      built.block.filePos = cursor;
      changedBlocks.set(hit.hash.blockIndex, built.block);
      appended.push(built.encodedData);
      cursor += built.encodedData.length;
    }

    const hashTableOffset = cursor;
    const blockTableOffset = hashTableOffset + this.header.hashTableEntries * 16;
    const archiveSize = blockTableOffset + this.header.blockTableEntries * 16;

    const prefix = Buffer.from(this.buffer.subarray(0, this.mpqOffset + this.header.hashTableOffset));
    const hashDec = Buffer.alloc(this.header.hashTableEntries * 16);
    for (let i = 0; i < this.hashEntries.length; i++) {
      const e = this.hashEntries[i];
      const off = i * 16;
      hashDec.writeUInt32LE(e.name1 >>> 0, off);
      hashDec.writeUInt32LE(e.name2 >>> 0, off + 4);
      hashDec.writeUInt16LE(e.locale, off + 8);
      hashDec.writeUInt16LE(e.platform, off + 10);
      hashDec.writeUInt32LE(e.blockIndex >>> 0, off + 12);
    }

    const blockDec = Buffer.alloc(this.header.blockTableEntries * 16);
    for (let i = 0; i < this.blockEntries.length; i++) {
      const old = this.blockEntries[i];
      const b = changedBlocks.get(i) || old;
      const off = i * 16;
      blockDec.writeUInt32LE(b.filePos >>> 0, off);
      blockDec.writeUInt32LE(b.cSize >>> 0, off + 4);
      blockDec.writeUInt32LE(b.fSize >>> 0, off + 8);
      blockDec.writeUInt32LE(b.flags >>> 0, off + 12);
    }

    const hashEnc = cryptTableDwords(hashDec, '(hash table)', 'encrypt');
    const blockEnc = cryptTableDwords(blockDec, '(block table)', 'encrypt');
    const output = Buffer.concat([prefix, ...appended, hashEnc, blockEnc]);

    output.writeUInt32LE(archiveSize, this.mpqOffset + 8);
    output.writeUInt32LE(hashTableOffset, this.mpqOffset + 16);
    output.writeUInt32LE(blockTableOffset, this.mpqOffset + 20);

    fs.writeFileSync(outputPath, output);
  }

  writeRepacked(outputPath, replacements = new Map()) {
    const normalized = new Map([...replacements.entries()].map(([name, data]) => [name.replace(/\//g, '\\'), Buffer.from(data)]));
    for (const fileName of normalized.keys()) {
      if (!this.lookup(fileName)) throw new Error(`Cannot replace missing MPQ file: ${fileName}`);
    }

    const fileNamesByBlock = new Map();
    for (const fileName of this.listFiles()) {
      const hit = this.lookup(fileName);
      if (!hit) throw new Error(`Listfile entry cannot be found in MPQ: ${fileName}`);
      fileNamesByBlock.set(hit.hash.blockIndex, fileName);
    }
    const listfileHit = this.lookup('(listfile)');
    if (listfileHit) fileNamesByBlock.set(listfileHit.hash.blockIndex, '(listfile)');

    const changedBlocks = new Map();
    const fileData = [];
    let cursor = this.header.headerSize;

    for (let i = 0; i < this.blockEntries.length; i++) {
      const oldBlock = this.blockEntries[i];
      if (!(oldBlock.flags & MPQ_FILE_EXISTS)) {
        changedBlocks.set(i, oldBlock);
        continue;
      }

      const fileName = fileNamesByBlock.get(i);
      if (!fileName) {
        throw new Error(`Cannot repack unknown MPQ block ${i}`);
      }

      const data = normalized.get(fileName) || this.readFile(fileName);
      const built = buildFileData(fileName, data, oldBlock, this.header.sectorSizeShift);
      built.block.filePos = cursor;
      changedBlocks.set(i, built.block);
      fileData.push(built.encodedData);
      cursor += built.encodedData.length;
    }

    const hashTableOffset = cursor;
    const blockTableOffset = hashTableOffset + this.header.hashTableEntries * 16;
    const archiveSize = blockTableOffset + this.header.blockTableEntries * 16;

    const prefix = Buffer.from(this.buffer.subarray(0, this.mpqOffset + this.header.headerSize));
    const hashDec = Buffer.alloc(this.header.hashTableEntries * 16);
    for (let i = 0; i < this.hashEntries.length; i++) {
      const e = this.hashEntries[i];
      const off = i * 16;
      hashDec.writeUInt32LE(e.name1 >>> 0, off);
      hashDec.writeUInt32LE(e.name2 >>> 0, off + 4);
      hashDec.writeUInt16LE(e.locale, off + 8);
      hashDec.writeUInt16LE(e.platform, off + 10);
      hashDec.writeUInt32LE(e.blockIndex >>> 0, off + 12);
    }

    const blockDec = Buffer.alloc(this.header.blockTableEntries * 16);
    for (let i = 0; i < this.blockEntries.length; i++) {
      const b = changedBlocks.get(i) || this.blockEntries[i];
      const off = i * 16;
      blockDec.writeUInt32LE(b.filePos >>> 0, off);
      blockDec.writeUInt32LE(b.cSize >>> 0, off + 4);
      blockDec.writeUInt32LE(b.fSize >>> 0, off + 8);
      blockDec.writeUInt32LE(b.flags >>> 0, off + 12);
    }

    const hashEnc = cryptTableDwords(hashDec, '(hash table)', 'encrypt');
    const blockEnc = cryptTableDwords(blockDec, '(block table)', 'encrypt');
    const output = Buffer.concat([prefix, ...fileData, hashEnc, blockEnc]);

    output.writeUInt32LE(archiveSize, this.mpqOffset + 8);
    output.writeUInt32LE(hashTableOffset, this.mpqOffset + 16);
    output.writeUInt32LE(blockTableOffset, this.mpqOffset + 20);

    fs.writeFileSync(outputPath, output);
  }
}

if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [cmd, archivePath, arg] = process.argv.slice(2);
  if (!cmd || !archivePath) {
    console.error('Usage: node mpq_tools.mjs <info|list|extract> <map.w3x> [outDir]');
    process.exit(2);
  }
  const archive = new MpqArchive(archivePath);
  if (cmd === 'info') {
    console.log(JSON.stringify({ mpqOffset: archive.mpqOffset, header: archive.header }, null, 2));
  } else if (cmd === 'list') {
    console.log(archive.listFiles().join('\n'));
  } else if (cmd === 'extract') {
    const files = archive.extractAll(arg || 'extract');
    console.log(`Extracted ${files.length} files`);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
}
