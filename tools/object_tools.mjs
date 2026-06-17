import fs from 'node:fs';

const TYPE_INT = 0;
const TYPE_REAL = 1;
const TYPE_UNREAL = 2;
const TYPE_STRING = 3;

function readId(buffer, offset) {
  return buffer.subarray(offset, offset + 4).toString('ascii');
}

function writeId(buffer, offset, id) {
  buffer.write(id, offset, 4, 'ascii');
}

class Reader {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }

  id() {
    const value = readId(this.buffer, this.offset);
    this.offset += 4;
    return value;
  }

  u32() {
    const value = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  i32() {
    const value = this.buffer.readInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  f32() {
    const value = this.buffer.readFloatLE(this.offset);
    this.offset += 4;
    return value;
  }

  cstring() {
    let end = this.offset;
    while (end < this.buffer.length && this.buffer[end] !== 0) end++;
    const value = this.buffer.subarray(this.offset, end).toString('utf8');
    this.offset = end + 1;
    return value;
  }
}

function writeI32(value) {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value, 0);
  return out;
}

function writeU32(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0, 0);
  return out;
}

function writeF32(value) {
  const out = Buffer.alloc(4);
  out.writeFloatLE(value, 0);
  return out;
}

function writeCString(value) {
  return Buffer.from(`${value}\0`, 'utf8');
}

function valueToBuffer(mod) {
  if (mod.type === TYPE_INT) return writeI32(mod.value);
  if (mod.type === TYPE_REAL || mod.type === TYPE_UNREAL) return writeF32(mod.value);
  if (mod.type === TYPE_STRING) return writeCString(mod.value);
  throw new Error(`Unsupported modification type ${mod.type} for ${mod.field}`);
}

function valueFromReader(reader, type) {
  if (type === TYPE_INT) return reader.i32();
  if (type === TYPE_REAL || type === TYPE_UNREAL) return reader.f32();
  if (type === TYPE_STRING) return reader.cstring();
  throw new Error(`Unsupported modification type ${type}`);
}

export function parseObjectData(buffer) {
  const reader = new Reader(buffer);
  const version = reader.u32();
  const tables = [];
  for (let tableIndex = 0; tableIndex < 2; tableIndex++) {
    const objectCount = reader.u32();
    const objects = [];
    for (let objectIndex = 0; objectIndex < objectCount; objectIndex++) {
      const originalId = reader.id();
      const newId = reader.id();
      const modificationCount = reader.u32();
      const modifications = [];
      for (let modificationIndex = 0; modificationIndex < modificationCount; modificationIndex++) {
        const field = reader.id();
        const type = reader.u32();
        const value = valueFromReader(reader, type);
        const endId = reader.id();
        modifications.push({ field, type, value, endId });
      }
      objects.push({ originalId, newId, modifications });
    }
    tables.push(objects);
  }
  if (reader.offset !== buffer.length) {
    throw new Error(`Object data parse ended at ${reader.offset}, file length is ${buffer.length}`);
  }
  return { version, tables };
}

export function buildObjectData(data) {
  const parts = [writeU32(data.version)];
  for (const table of data.tables) {
    parts.push(writeU32(table.length));
    for (const object of table) {
      const head = Buffer.alloc(12);
      writeId(head, 0, object.originalId);
      writeId(head, 4, object.newId);
      head.writeUInt32LE(object.modifications.length, 8);
      parts.push(head);
      for (const mod of object.modifications) {
        const modHead = Buffer.alloc(8);
        writeId(modHead, 0, mod.field);
        modHead.writeUInt32LE(mod.type, 4);
        const end = Buffer.alloc(4);
        writeId(end, 0, mod.endId);
        parts.push(modHead, valueToBuffer(mod), end);
      }
    }
  }
  return Buffer.concat(parts);
}

export function objectId(object) {
  return object.newId !== '\0\0\0\0' ? object.newId : object.originalId;
}

export function findObject(data, id) {
  for (const table of data.tables) {
    for (const object of table) {
      if (objectId(object) === id) return object;
    }
  }
  return null;
}

export function getMod(object, field) {
  return object.modifications.find((mod) => mod.field === field);
}

export function setMod(object, field, type, value) {
  let mod = getMod(object, field);
  if (!mod) {
    mod = { field, type, value, endId: objectId(object) };
    object.modifications.push(mod);
  } else {
    mod.type = type;
    mod.value = value;
  }
  return mod;
}

export function listObjectMods(filePath, ids) {
  const data = parseObjectData(fs.readFileSync(filePath));
  const result = {};
  for (const id of ids) {
    const object = findObject(data, id);
    result[id] = object
      ? object.modifications.map((mod) => ({ field: mod.field, type: mod.type, value: mod.value }))
      : null;
  }
  return result;
}

if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [, , filePath, ...ids] = process.argv;
  console.log(JSON.stringify(listObjectMods(filePath, ids), null, 2));
}
