/* global process, console */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const releaseDir = path.resolve(process.cwd(), process.argv[2] ?? 'release');
const manifestPath = path.join(releaseDir, 'SHA256SUMS.txt');
if (!fs.existsSync(manifestPath)) {
  console.error(`checksum manifest not found: ${manifestPath}`);
  process.exit(1);
}

const recorded = new Map();
for (const rawLine of fs.readFileSync(manifestPath, 'utf8').split(/\r?\n/u)) {
  const line = rawLine.trimEnd();
  if (!line) continue;
  const match = /^([a-f0-9]{64}) {2}(.+)$/u.exec(line);
  if (!match) {
    console.error(`invalid checksum line: ${rawLine}`);
    process.exit(1);
  }
  const [, digest, name] = match;
  if (recorded.has(name)) {
    console.error(`duplicate checksum entry: ${name}`);
    process.exit(1);
  }
  recorded.set(name, digest);
}

const actualFiles = new Set(
  fs
    .readdirSync(releaseDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:exe|blockmap)$/iu.test(entry.name))
    .map((entry) => entry.name),
);
for (const name of recorded.keys()) {
  if (!actualFiles.has(name)) {
    console.error(`checksum entry has no artifact: ${name}`);
    process.exit(1);
  }
}
for (const name of actualFiles) {
  if (!recorded.has(name)) {
    console.error(`artifact missing from checksum manifest: ${name}`);
    process.exit(1);
  }
}

for (const [name, expected] of recorded) {
  const actual = createHash('sha256').update(fs.readFileSync(path.join(releaseDir, name))).digest('hex');
  if (actual !== expected) {
    console.error(`checksum mismatch: ${name}\n  expected ${expected}\n  actual   ${actual}`);
    process.exit(1);
  }
}
console.log(`SHA256SUMS OK (${recorded.size} files)`);