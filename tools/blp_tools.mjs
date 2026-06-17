import fs from 'node:fs';
import jpeg from 'jpeg-js';

function findStartOfFrame(jpegBuffer) {
  for (let i = 2; i < jpegBuffer.length - 1; i++) {
    if (jpegBuffer[i] === 0xff && jpegBuffer[i + 1] === 0xc0) return i;
  }
  throw new Error('Could not find JPEG baseline SOF0 marker');
}

export function jpegToBlp1(jpegBuffer, width, height) {
  const split = findStartOfFrame(jpegBuffer);
  const jpegHeader = jpegBuffer.subarray(0, split);
  const mipData = jpegBuffer.subarray(split);
  const headerSize = 160;
  const mipOffset = headerSize + jpegHeader.length;
  const out = Buffer.alloc(mipOffset + mipData.length);

  out.write('BLP1', 0, 4, 'ascii');
  out.writeUInt32LE(0, 4); // JPEG
  out.writeUInt32LE(8, 8); // alpha bits, matches the original loading texture
  out.writeUInt32LE(width, 12);
  out.writeUInt32LE(height, 16);
  out.writeUInt32LE(4, 20);
  out.writeUInt32LE(1, 24);
  out.writeUInt32LE(mipOffset, 28);
  out.writeUInt32LE(mipData.length, 92);
  out.writeUInt32LE(jpegHeader.length, 156);
  jpegHeader.copy(out, 160);
  mipData.copy(out, mipOffset);
  return out;
}

function resizeRgbaNearest(image, width, height) {
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, Math.floor((y * image.height) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1, Math.floor((x * image.width) / width));
      const src = (sy * image.width + sx) * 4;
      const dst = (y * width + x) * 4;
      out[dst] = image.data[src];
      out[dst + 1] = image.data[src + 1];
      out[dst + 2] = image.data[src + 2];
      out[dst + 3] = image.data[src + 3];
    }
  }
  return { data: out, width, height };
}

export function jpegToBlp1WithMipmaps(jpegBuffer, quality = 90) {
  const base = jpeg.decode(jpegBuffer, true);
  const mipJpegs = [];
  let sharedHeader = null;
  let width = base.width;
  let height = base.height;

  for (let i = 0; i < 16 && width >= 1 && height >= 1; i++) {
    const image = i === 0 ? base : resizeRgbaNearest(base, width, height);
    const encoded = jpeg.encode(image, quality).data;
    const split = findStartOfFrame(encoded);
    const header = encoded.subarray(0, split);
    if (sharedHeader === null) sharedHeader = header;
    mipJpegs.push(encoded.subarray(split));
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
    if (width === 1 && height === 1 && i > 0) break;
  }

  const headerSize = 160;
  const jpegHeaderSize = sharedHeader.length;
  let cursor = headerSize + jpegHeaderSize;
  const mipOffsets = [];
  const mipSizes = [];
  for (const mip of mipJpegs) {
    mipOffsets.push(cursor);
    mipSizes.push(mip.length);
    cursor += mip.length;
  }

  const out = Buffer.alloc(cursor);
  out.write('BLP1', 0, 4, 'ascii');
  out.writeUInt32LE(0, 4);
  out.writeUInt32LE(8, 8);
  out.writeUInt32LE(base.width, 12);
  out.writeUInt32LE(base.height, 16);
  out.writeUInt32LE(4, 20);
  out.writeUInt32LE(1, 24);
  for (let i = 0; i < mipOffsets.length; i++) out.writeUInt32LE(mipOffsets[i], 28 + i * 4);
  for (let i = 0; i < mipSizes.length; i++) out.writeUInt32LE(mipSizes[i], 92 + i * 4);
  out.writeUInt32LE(jpegHeaderSize, 156);
  sharedHeader.copy(out, 160);
  cursor = headerSize + jpegHeaderSize;
  for (const mip of mipJpegs) {
    mip.copy(out, cursor);
    cursor += mip.length;
  }
  return out;
}

export function blp1ToJpeg(blpBuffer, mipmap = 0) {
  if (blpBuffer.subarray(0, 4).toString('ascii') !== 'BLP1') {
    throw new Error('Not a BLP1 file');
  }
  if (blpBuffer.readUInt32LE(4) !== 0) {
    throw new Error('Only BLP1 JPEG content is supported');
  }
  const headerSize = blpBuffer.readUInt32LE(156);
  const mipOffset = blpBuffer.readUInt32LE(28 + mipmap * 4);
  const mipSize = blpBuffer.readUInt32LE(92 + mipmap * 4);
  return Buffer.concat([
    blpBuffer.subarray(160, 160 + headerSize),
    blpBuffer.subarray(mipOffset, mipOffset + mipSize),
  ]);
}

if (process.argv[1] && import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const [cmd, input, output] = process.argv.slice(2);
  if (cmd === 'extract-jpg') {
    fs.writeFileSync(output, blp1ToJpeg(fs.readFileSync(input)));
  } else if (cmd === 'make-blp') {
    const inputJpeg = fs.readFileSync(input);
    const image = jpeg.decode(inputJpeg, true);
    fs.writeFileSync(output, jpegToBlp1(inputJpeg, image.width, image.height));
  } else if (cmd === 'make-blp-mips') {
    const inputJpeg = fs.readFileSync(input);
    fs.writeFileSync(output, jpegToBlp1WithMipmaps(inputJpeg));
  } else {
    console.error('Usage: node blp_tools.mjs <extract-jpg|make-blp|make-blp-mips> <input> <output>');
    process.exit(2);
  }
}
