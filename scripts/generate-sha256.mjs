/* global process, console */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const releaseDir = path.resolve(process.cwd(), process.argv[2] ?? 'release');
if (!fs.existsSync(releaseDir)) {
  console.error(`release directory not found: ${releaseDir}`);
  process.exit(1);
}

const files = fs
  .readdirSync(releaseDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:exe|blockmap)$/iu.test(entry.name))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b));

if (files.length === 0) {
  console.error('no .exe or .blockmap release artifacts found');
  process.exit(1);
}

const lines = files.map((name) => {
  const digest = createHash('sha256').update(fs.readFileSync(path.join(releaseDir, name))).digest('hex');
  return `${digest}  ${name}`;
});
const manifestPath = path.join(releaseDir, 'SHA256SUMS.txt');
fs.writeFileSync(manifestPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`wrote ${manifestPath} (${files.length} files)`);
for (const line of lines) console.log(line);