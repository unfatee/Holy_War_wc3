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
    while (end < this.buffer.length && this.buffer[end] !== 0) end += 1;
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

function valueFromReader(reader, type) {
  if (type === TYPE_INT) return reader.i32();
  if (type === TYPE_REAL || type === TYPE_UNREAL) return reader.f32();
  if (type === TYPE_STRING) return reader.cstring();
  throw new Error(`Unsupported ability modification type ${type}`);
}

function valueToBuffer(mod) {
  if (mod.type === TYPE_INT) return writeI32(mod.value);
  if (mod.type === TYPE_REAL || mod.type === TYPE_UNREAL) return writeF32(mod.value);
  if (mod.type === TYPE_STRING) return writeCString(mod.value);
  throw new Error(`Unsupported ability modification type ${mod.type} for ${mod.field}`);
}

export function abilityId(object) {
  return object.newId !== '\0\0\0\0' ? object.newId : object.originalId;
}

export function parseAbilityData(buffer) {
  const reader = new Reader(buffer);
  const version = reader.u32();
  const tables = [];
  for (let tableIndex = 0; tableIndex < 2; tableIndex += 1) {
    const objectCount = reader.u32();
    const objects = [];
    for (let objectIndex = 0; objectIndex < objectCount; objectIndex += 1) {
      const originalId = reader.id();
      const newId = reader.id();
      const modificationCount = reader.u32();
      const modifications = [];
      for (let modificationIndex = 0; modificationIndex < modificationCount; modificationIndex += 1) {
        const field = reader.id();
        const type = reader.u32();
        const level = reader.u32();
        const dataPointer = reader.u32();
        const value = valueFromReader(reader, type);
        const endId = reader.id();
        modifications.push({ field, type, level, dataPointer, value, endId });
      }
      objects.push({ originalId, newId, modifications });
    }
    tables.push(objects);
  }
  if (reader.offset !== buffer.length) {
    throw new Error(`Ability data parse ended at ${reader.offset}, file length is ${buffer.length}`);
  }
  return { version, tables };
}

export function buildAbilityData(data) {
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
        const modHead = Buffer.alloc(16);
        writeId(modHead, 0, mod.field);
        modHead.writeUInt32LE(mod.type, 4);
        modHead.writeUInt32LE(mod.level ?? 0, 8);
        modHead.writeUInt32LE(mod.dataPointer ?? 0, 12);
        const end = Buffer.alloc(4);
        writeId(end, 0, mod.endId ?? '\0\0\0\0');
        parts.push(modHead, valueToBuffer(mod), end);
      }
    }
  }
  return Buffer.concat(parts);
}

export function findAbility(data, id) {
  for (const table of data.tables) {
    for (const object of table) {
      if (abilityId(object) === id) return object;
    }
  }
  return null;
}

export function getAbilityMod(object, field, level = 0, dataPointer = 0) {
  return object.modifications.find((mod) => (
    mod.field === field
    && mod.level === level
    && mod.dataPointer === dataPointer
  ));
}

export function setAbilityMod(object, field, type, value, level = 0, dataPointer = 0) {
  let mod = getAbilityMod(object, field, level, dataPointer);
  if (!mod) {
    mod = { field, type, level, dataPointer, value, endId: '\0\0\0\0' };
    object.modifications.push(mod);
  } else {
    mod.type = type;
    mod.value = value;
  }
  return mod;
}

if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [, , filePath, ...ids] = process.argv;
  const data = parseAbilityData(fs.readFileSync(filePath));
  const result = {};
  for (const id of ids) {
    const object = findAbility(data, id);
    result[id] = object
      ? object.modifications.map((mod) => ({
          field: mod.field,
          type: mod.type,
          level: mod.level,
          dataPointer: mod.dataPointer,
          value: mod.value,
        }))
      : null;
  }
  console.log(JSON.stringify(result, null, 2));
}
