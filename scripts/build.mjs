import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MpqArchive } from '../tools/mpq_tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(repoRoot, 'source');
const baseMap = path.join(repoRoot, 'dist', 'HOLY_WAR_3.72_fix3.w3x');
const buildDir = path.join(repoRoot, 'build');
const outputName = process.argv[2] || 'HOLY_WAR_3.72_fix3_rebuilt.w3x';
const mapTitle = process.argv[3] || 'HOLY_WAR_3.72_fix3';
const outputPath = path.join(buildDir, outputName);

function patchMapHeader(filePath, title) {
  const buffer = fs.readFileSync(filePath);
  if (buffer.subarray(0, 4).toString('ascii') !== 'HM3W') {
    throw new Error(`Unexpected Warcraft map header in ${filePath}`);
  }

  let titleLength = 0;
  while (8 + titleLength < buffer.length && buffer[8 + titleLength] !== 0) {
    titleLength += 1;
  }

  if (title.length > titleLength) {
    throw new Error(`Map header title is too short for "${title}". Use a shorter title.`);
  }

  buffer.fill(0, 8, 8 + titleLength + 1);
  buffer.write(title.padEnd(titleLength, ' '), 8, titleLength, 'ascii');
  buffer[8 + titleLength] = 0;
  fs.writeFileSync(filePath, buffer);
}

function sourcePathFor(fileName) {
  return path.join(sourceDir, ...fileName.split(/[\\/]/));
}

fs.mkdirSync(buildDir, { recursive: true });

const archive = new MpqArchive(baseMap);
const replacements = new Map();

for (const fileName of archive.listFiles()) {
  if (fileName === '(listfile)') continue;
  const sourcePath = sourcePathFor(fileName);
  if (fs.existsSync(sourcePath) && fs.statSync(sourcePath).isFile()) {
    replacements.set(fileName, fs.readFileSync(sourcePath));
  }
}

archive.writeRepacked(outputPath, replacements);
patchMapHeader(outputPath, mapTitle);

console.log(JSON.stringify({
  output: outputPath,
  title: mapTitle,
  replacedFiles: replacements.size,
  size: fs.statSync(outputPath).size
}, null, 2));
