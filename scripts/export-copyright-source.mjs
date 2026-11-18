#!/usr/bin/env node
/* global process, console */
/**
 * Export product source for a Chinese software copyright application.
 *
 * - Only src/**.ts and src/**.tsx (product source, not tests/docs/tools).
 * - 50 lines per page, 60 pages: first 30 + last 30 when enough source exists.
 * - Each page carries the software name/version and page number.
 *
 * Output is HTML intended for browser "Print to PDF"; a plain text copy is also
 * written. No network or secret access is performed.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { glob } from 'node:fs/promises';

const ROOT = process.cwd();
const OUT = join(ROOT, 'copyright-output');
const SOFTWARE_NAME = process.env.COPYRIGHT_NAME
  ?? 'Aether Agent Studio 智能体工作台软件';
const SOFTWARE_VERSION = process.env.COPYRIGHT_VERSION ?? 'V0.1.0';
const LINES_PER_PAGE = 50;
const PAGES = 60;
const SELECTED_PAGES = PAGES / 2;

function escapeHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

async function collectFiles() {
  const files = [];
  for await (const path of glob('src/**/*.{ts,tsx}', { cwd: ROOT })) {
    if (path.endsWith('.d.ts')) continue;
    files.push(path);
  }
  files.sort();
  return files;
}

async function collectLines(files) {
  const lines = [];
  for (const file of files) {
    const text = await readFile(join(ROOT, file), 'utf8');
    const fileLines = text.replaceAll('\r\n', '\n').split('\n');
    while (fileLines.length > 0 && fileLines.at(-1) === '') fileLines.pop();
    if (fileLines.length === 0) continue;
    lines.push(`// ===== ${file} =====`);
    lines.push(...fileLines);
    lines.push('');
  }
  return lines;
}

function selectLines(lines) {
  const totalPages = Math.ceil(lines.length / LINES_PER_PAGE);
  if (totalPages <= PAGES) return lines;
  const first = lines.slice(0, SELECTED_PAGES * LINES_PER_PAGE);
  const last = lines.slice(-SELECTED_PAGES * LINES_PER_PAGE);
  return [...first, '', '// ===== [middle omitted for copyright submission] =====', '', ...last]
    .slice(0, PAGES * LINES_PER_PAGE);
}

function pageHtml(lines, pageNumber, total) {
  return `<section class="page">
  <header>${escapeHtml(SOFTWARE_NAME)} ${escapeHtml(SOFTWARE_VERSION)} · 第 ${pageNumber} / ${total} 页</header>
  <pre>${escapeHtml(lines.join('\n'))}</pre>
</section>`;
}

function textPage(lines, pageNumber, total) {
  return [
    `${SOFTWARE_NAME} ${SOFTWARE_VERSION} · 第 ${pageNumber} / ${total} 页`,
    ...lines,
    '',
    '\f',
  ].join('\n');
}

const files = await collectFiles();
const allLines = await collectLines(files);
const selected = selectLines(allLines);
const totalPages = Math.ceil(selected.length / LINES_PER_PAGE);
const pages = [];
for (let index = 0; index < totalPages; index += 1) {
  pages.push(selected.slice(index * LINES_PER_PAGE, (index + 1) * LINES_PER_PAGE));
}

await mkdir(OUT, { recursive: true });
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${escapeHtml(SOFTWARE_NAME)} ${escapeHtml(SOFTWARE_VERSION)} 源程序</title>
<style>
  @page { size: A4; margin: 18mm 14mm 16mm 14mm; }
  body { font: 10px/1.35 "Cascadia Mono", Consolas, monospace; margin: 0; color: #000; }
  .page { page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  header { font: 9px/1.2 Arial, sans-serif; border-bottom: 1px solid #000;
    margin-bottom: 6px; padding-bottom: 3px; }
  pre { margin: 0; white-space: pre-wrap; word-break: break-all; }
</style></head><body>
${pages.map((lines, index) => pageHtml(lines, index + 1, pages.length)).join('\n')}
</body></html>`;
await writeFile(join(OUT, 'source-code.html'), html, 'utf8');
await writeFile(join(OUT, 'source-code.txt'),
  pages.map((lines, index) => textPage(lines, index + 1, pages.length)).join('\n'), 'utf8');
await writeFile(join(OUT, 'source-manifest.json'), JSON.stringify({
  softwareName: SOFTWARE_NAME,
  version: SOFTWARE_VERSION,
  sourceFiles: files.length,
  sourceLines: allLines.length,
  selectedLines: selected.length,
  pages: pages.length,
  linesPerPage: LINES_PER_PAGE,
  generatedAt: new Date().toISOString(),
  files: files.map((file) => relative(ROOT, join(ROOT, file))),
}, null, 2));
console.log(JSON.stringify({
  softwareName: SOFTWARE_NAME,
  version: SOFTWARE_VERSION,
  sourceFiles: files.length,
  sourceLines: allLines.length,
  pages: pages.length,
  html: join(OUT, 'source-code.html'),
  text: join(OUT, 'source-code.txt'),
}, null, 2));