import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { claimRun, assertOwned, contextFor, failRun, transitionRun,
  verifyRunManifest } from './run-lifecycle.mjs';

const fail = (message) => { throw new Error(message); };
const sha = (value) => createHash('sha256').update(value).digest('hex');
const slash = String.fromCharCode(92);
const names = ['renderer', 'main', 'preload', 'profile', 'userData', 'sessionData',
  'database', 'logs', 'rawEvidence', 'reports', 'buildCache'];

export function absolute(value, platform = process.platform) {
  if (typeof value !== 'string' || !value || value.length > 240
    || [...value].some((c) => c.charCodeAt(0) < 32)) fail('INVALID_PATH');
  const p = platform === 'win32' ? path.win32 : path.posix;
  const parts = value.split(slash).join('/').split('/');
  if (!p.isAbsolute(value) || parts.includes('..')) fail('ABSOLUTE_NO_TRAVERSAL_REQUIRED');
  if (platform === 'win32') {
    if (!/^[a-z]:/iu.test(value) || !['/', slash].includes(value[2])
      || value.slice(2).includes(':')) fail('LOCAL_DRIVE_REQUIRED');
    for (const part of parts.slice(1).filter(Boolean)) {
      if (/[. ]$/u.test(part) || [...part].some((c) => '<>"|?*'.includes(c))
        || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/iu.test(part)) fail('AMBIGUOUS_WINDOWS_PATH');
    }
  }
  const normalized = p.normalize(value);
  return normalized.length > p.parse(normalized).root.length && normalized.endsWith(p.sep)
    ? normalized.slice(0, -1) : normalized;
}

export function within(parent, child, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let a = absolute(parent, platform), b = absolute(child, platform);
  if (platform === 'win32') { a = a.toLowerCase(); b = b.toLowerCase(); }
  const relative = p.relative(a, b);
  return relative === '' || (!p.isAbsolute(relative) && relative !== '..'
    && !relative.startsWith(`..${p.sep}`));
}
const overlaps = (a, b) => within(a, b) || within(b, a);
const comparable = (value) => {
  const normalized = absolute(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

function windowsAttributes(targets) {
  if (process.platform !== 'win32') return;
  if (!Array.isArray(targets)) targets = [targets];
  // Fixed, read-only script. Literal path via environment, not command text.
  const script = `$ErrorActionPreference='Stop';
    foreach($target in (ConvertFrom-Json $env:AAS_INSPECT_PATHS)){ $p=$target;
    $d=[System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($p));
    if($d.DriveType -ne 'Fixed' -or $d.DriveFormat -ne 'NTFS'){throw 'UNSUPPORTED_VOLUME'};
    while($p){
      $i=Get-Item -LiteralPath $p -Force;
      if(($i.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0){throw 'REPARSE_POINT'};
      $parent=[System.IO.Directory]::GetParent($p);
      if($null -eq $parent){break}; $p=$parent.FullName;
    }};
    [Console]::Write('PLAIN')`;
  const exe = path.join(process.env.SystemRoot ?? 'C:/Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe');
  const unique = [...new Set(targets)];
  for (let i = 0; i < unique.length; i += 40) {
    const result = execFileSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, AAS_INSPECT_PATHS: JSON.stringify(unique.slice(i, i + 40)) }, encoding: 'utf8',
      windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result !== 'PLAIN') fail('UNVERIFIED_WINDOWS_ATTRIBUTES');
  }
}

function inspectNativePath(target, attributes) {
  target = absolute(target);
  const root = path.parse(target).root;
  let current = root;
  for (const component of ['', ...path.relative(root, target).split(path.sep).filter(Boolean)]) {
    if (component) current = path.join(current, component);
    let stat;
    try { stat = fs.lstatSync(current); } catch (error) {
      if (error.code === 'ENOENT') { attributes.push(path.dirname(current)); return target; }
      throw error;
    }
    if (stat.isSymbolicLink()) fail('LINK_OR_JUNCTION_DENIED');
    const real = fs.realpathSync.native(current);
    if (comparable(current) !== comparable(real)) fail('REALPATH_ALIAS_DENIED');
    if (current !== target && !stat.isDirectory()) fail('NON_DIRECTORY_ANCESTOR');
  }
  attributes.push(target);
  return target;
}

export function inspectPath(target) {
  const attributes = [];
  const checked = inspectNativePath(target, attributes);
  windowsAttributes(attributes);
  return checked;
}

export function layout({ repository, root, directories = {}, protectedPaths = [] }) {
  const attributes = [];
  const inspect = (item) => inspectNativePath(item, attributes);
  repository = inspect(repository); root = inspect(root);
  if (!fs.statSync(repository).isDirectory()) fail('REPOSITORY_REQUIRED');
  if (overlaps(repository, root)) fail('ROOT_REPOSITORY_OVERLAP');
  if (Object.keys(directories).some((key) => !names.includes(key))) fail('UNKNOWN_DIRECTORY_ROLE');
  const dirs = Object.fromEntries(names.map((key) => [key, inspect(directories[key] ?? path.join(root, key))]));
  const protectedList = [repository, ...protectedPaths.map((item) => inspect(item))];
  for (const directory of Object.values(dirs)) {
    if (!within(root, directory) || within(directory, root)) fail('DIRECTORY_OUTSIDE_ROOT');
    // Exact spelling here also prevents case-sensitive NTFS children from
    // escaping through a differently cased sibling. Containment alone folds case.
    if (path.dirname(directory) !== root) fail('DIRECT_CHILD_REQUIRED');
    if (protectedList.some((item) => overlaps(directory, item))) fail('PROTECTED_OVERLAP');
  }
  if (protectedList.some((item) => overlaps(root, item))) fail('PROTECTED_OVERLAP');
  const values = Object.values(dirs);
  for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length; j++)
    if (overlaps(values[i], values[j])) fail('DIRECTORY_ROLE_OVERLAP');
  if (!fs.statSync(path.dirname(root)).isDirectory()) fail('EXISTING_PARENT_REQUIRED');
  windowsAttributes(attributes);
  return Object.freeze({ repository, root, directories: Object.freeze(dirs),
    protectedPaths: Object.freeze(protectedList.slice(1)),
    databaseFile: path.join(dirs.database, 'aether-test.sqlite'),
    databaseWal: path.join(dirs.database, 'aether-test.sqlite-wal'),
    databaseShm: path.join(dirs.database, 'aether-test.sqlite-shm') });
}

export function assertFresh(plan) {
  const checked = layout(plan);
  try { fs.lstatSync(checked.root); } catch (error) {
    if (error.code === 'ENOENT') return checked;
    throw error;
  }
  fail('TARGET_ALREADY_EXISTS_UNKNOWN_OR_HISTORICAL_CONTENT');
}

function git(repository, args) {
  return execFileSync('git', ['--no-optional-locks', '-C', repository, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' },
  });
}

function record(repository, relative, inspect) {
  if (typeof relative !== 'string' || relative.length > 240 || relative.includes(slash)
    || path.posix.isAbsolute(relative) || relative.split('/').some((p) => !p || p === '.' || p === '..')
    || relative.split('/').some((p) => p.startsWith('.env') || /[.](pem|key)$/iu.test(p))) fail('INVALID_INPUT');
  const file = inspect(path.join(repository, relative));
  if (!within(repository, file)) fail('INPUT_ESCAPE');
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) fail('INPUT_SIZE_OR_TYPE');
  const data = fs.readFileSync(file);
  const after = fs.lstatSync(file);
  if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size
    || stat.mtimeMs !== after.mtimeMs || data.length !== stat.size) fail('INPUT_CHANGED_WHILE_READING');
  return { path: relative, type: 'file', size: stat.size, sha256: sha(data) };
}

export function inputRecord(repository, relative) {
  return record(repository, relative, inspectPath);
}

export function workspaceSnapshot(repository, protectedFiles, { gitRead = git } = {}) {
  repository = inspectPath(repository);
  const zero = String.fromCharCode(0);
  const readGit = (args) => gitRead(repository, args);
  const branch = readGit(['branch', '--show-current']).trim();
  // Empty upstream is metadata, not permission; actual Git failures propagate.
  const upstream = branch
    ? readGit(['for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`]).trim()
    : '';
  const files = readGit(['ls-files', '-z']).split(zero).filter(Boolean).sort();
  const untracked = readGit(['ls-files', '--others', '--exclude-standard', '-z'])
    .split(zero).filter(Boolean).sort();
  if (files.length + untracked.length > 4096) fail('WORKSPACE_FILE_COUNT_LIMIT');
  const attributes = [];
  const inspect = (item) => inspectNativePath(item, attributes);
  const result = {
    branch,
    head: readGit(['rev-parse', 'HEAD']).trim(),
    upstream: upstream || 'NONE',
    aheadBehind: upstream
      ? readGit(['rev-list', '--left-right', '--count', 'HEAD...@{u}']).trim()
      : 'UNKNOWN',
    status: readGit(['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    staged: readGit(['diff', '--cached', '--name-status', '-z']),
    unstaged: readGit(['diff', '--name-status', '-z']),
    tracked: files.map((file) => record(repository, file, inspect)),
    untracked: untracked.map((file) => record(repository, file, inspect)),
    ignoredPolicy: 'excluded-by-gitignore-not-scanned-not-protected',
    generatedExclusions: ['node_modules', 'dist', 'dist-electron', 'ignored-evidence'],
    protected: protectedFiles.map((file) => record(repository, file, inspect)).sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  };
  windowsAttributes(attributes);
  return result;
}

export function canonical(value) {
  let nodes = 0;
  const active = new WeakSet();
  function encode(item, depth) {
    if (++nodes > 50000 || depth > 32) fail('CANONICAL_COMPLEXITY_LIMIT');
    if (item === null || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'string') {
      if (item.length > 1024 * 1024) fail('STRING_LIMIT');
      return JSON.stringify(item);
    }
    if (typeof item === 'number' && Number.isSafeInteger(item)) return JSON.stringify(item);
    if (!item || typeof item !== 'object' || active.has(item)) fail('INVALID_CANONICAL_VALUE');
    active.add(item);
    try {
      if (Array.isArray(item)) {
        if (Object.getOwnPropertySymbols(item).length
          || Object.keys(item).length !== item.length
          || Object.keys(item).some((key, i) => key !== String(i))) fail('INVALID_ARRAY_SHAPE');
        const descriptors = Object.getOwnPropertyDescriptors(item);
        for (let i = 0; i < item.length; i++)
          if (!Object.hasOwn(descriptors[i], 'value')) fail('INVALID_ARRAY_ACCESSOR');
        return `[${Array.from({ length: item.length }, (_, i) =>
          encode(descriptors[i].value, depth + 1)).join(',')}]`;
      }
      if (Object.getPrototypeOf(item) !== Object.prototype
        || Object.getOwnPropertySymbols(item).length) fail('INVALID_CANONICAL_VALUE');
      const descriptors = Object.getOwnPropertyDescriptors(item);
      const keys = Object.keys(descriptors).sort();
      for (const key of keys) {
        const descriptor = descriptors[key];
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
          fail('INVALID_CANONICAL_PROPERTY');
      }
      return `{${keys.map((key) =>
        `${JSON.stringify(key)}:${encode(descriptors[key].value, depth + 1)}`).join(',')}}`;
    } finally { active.delete(item); }
  }
  return encode(value, 0);
}

export function preflight(plan, expectedWorkspace) {
  if (!expectedWorkspace?.protected?.length) fail('PROTECTED_BASELINE_REQUIRED');
  const checked = assertFresh(plan);
  const protectedNow = expectedWorkspace.protected.map((item) => inputRecord(checked.repository, item.path));
  if (canonical(protectedNow) !== canonical(expectedWorkspace.protected)) fail('PROTECTED_FILE_CHANGED');
  const observed = workspaceSnapshot(checked.repository, expectedWorkspace.protected.map((item) => item.path));
  if (canonical(observed) !== canonical(expectedWorkspace)) fail('WORKSPACE_CHANGED');
  return checked;
}

export function createDirectories(plan, expectedWorkspace, { runId = randomUUID() } = {}) {
  const checked = preflight(plan, expectedWorkspace);
  const context = claimRun(checked, runId);
  try {
    for (const directory of Object.values(checked.directories)) {
      assertOwned(context);
      inspectPath(directory);
      fs.mkdirSync(directory, { recursive: false, mode: 0o700 });
      inspectPath(directory);
      assertOwned(context);
    }
  } catch { failRun(context); throw new Error('RUN_DIRECTORY_INITIALIZATION_FAILED_SCENE_RETAINED'); }
  return checked;
}

export function expectedOutputs(plan) {
  const d = plan.directories;
  return { rendererEntry: path.join(d.renderer, 'index.html'),
    mainEntry: path.join(d.main, 'electron/main/main.js'),
    preloadEntry: path.join(d.preload, 'preload.cjs'),
    rendererAssets: path.join(d.renderer, 'assets'), mainShared: path.join(d.main, 'shared') };
}

export function makeManifest(plan, { inputs, runId = randomUUID(), createdAt = new Date().toISOString(),
  buildConfiguration }) {
  const checked = assertFresh(plan);
  return manifestFor(checked, { inputs, runId, createdAt, buildConfiguration });
}

function manifestFor(checked, { inputs, runId, createdAt, buildConfiguration }) {
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 4096
    || new Set(inputs).size !== inputs.length) fail('INPUT_LIST_REQUIRED');
  const attributes = [];
  const records = inputs.map((file) => record(checked.repository, file,
    (item) => inspectNativePath(item, attributes))).sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  windowsAttributes(attributes);
  if (!/^[a-zA-Z0-9-]{1,80}$/u.test(runId) || typeof createdAt !== 'string'
    || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$/u.test(createdAt)
    || !Number.isFinite(Date.parse(createdAt))) fail('RUN_ID_OR_DATE');
  const payload = { schema: 'aas-isolation-manifest', version: 2, runId, createdAt,
    mode: buildConfiguration === undefined ? 'infrastructure-only' : 'isolated-build',
    layout: checked, inputs: records,
    entry: expectedOutputs(checked).mainEntry, expectedOutputs: expectedOutputs(checked),
    processes: [], limitations: ['selected-inputs-only', 'not-a-workspace-snapshot',
      'not-full-runtime-dependency-binding', 'not-process-tree-termination-proof',
      'sha256-is-not-authentication', 'no-output-attestation-before-build'] };
  if (buildConfiguration !== undefined) payload.buildConfiguration = buildConfiguration;
  return { payload, integrity: { algorithm: 'sha256', digest: sha(canonical(payload)) } };
}

export function verifyManifest(manifest, plan, inputPaths, buildConfiguration) {
  if (!manifest || Object.keys(manifest).sort().join(',') !== 'integrity,payload'
    || Object.keys(manifest.integrity ?? {}).sort().join(',') !== 'algorithm,digest'
    || manifest.integrity.algorithm !== 'sha256'
    || manifest.integrity.digest !== sha(canonical(manifest.payload))) fail('MANIFEST_INTEGRITY');
  const expected = manifestFor(layout(plan), { inputs: inputPaths, runId: manifest.payload.runId,
    createdAt: manifest.payload.createdAt, buildConfiguration });
  if (canonical(expected) !== canonical(manifest)) fail('MANIFEST_SCHEMA_OR_INPUT_CHANGED');
  return true;
}

export function initializeRun(plan, baseline, options) {
  const manifest = makeManifest(plan, options);
  const checked = createDirectories(plan, baseline, { ...options, runId: manifest.payload.runId });
  return finalizeRun(checked, baseline, options, manifest);
}

export function finalizeRun(checked, baseline, options, initialManifest) {
  const context = contextFor(checked, initialManifest?.payload.runId ?? options.runId);
  try {
    const manifest = initialManifest ?? manifestFor(checked, {
      ...options, createdAt: new Date().toISOString(),
    });
    verifyManifest(manifest, checked, options.inputs, options.buildConfiguration);
    const destination = path.join(checked.directories.reports, 'manifest.json');
    inspectPath(destination);
    fs.writeFileSync(destination, canonical(manifest) + String.fromCharCode(10), { flag: 'wx' });
    const validate = () => assertBuildReady(checked, baseline, options.inputs,
      options.buildConfiguration, ['initializing']);
    transitionRun(context, 'ready', manifest.integrity.digest, validate);
    return { layout: checked, manifest, manifestPath: destination };
  } catch {
    const reason = failRun(context);
    throw new Error(`RUN_INITIALIZATION_FAILED_${reason}`);
  }
}

export function assertBuildReady(plan, expectedWorkspace, inputPaths, buildConfiguration,
  states = ['ready']) {
  if (!expectedWorkspace?.protected?.length) fail('PROTECTED_BASELINE_REQUIRED');
  const checked = layout(plan);
  const observed = workspaceSnapshot(checked.repository,
    expectedWorkspace.protected.map((item) => item.path));
  if (canonical(observed) !== canonical(expectedWorkspace)) fail('WORKSPACE_CHANGED');
  const entries = (directory) => {
    inspectPath(directory);
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory()) fail('OUTPUT_DIRECTORY_TYPE');
    return fs.readdirSync(directory).sort();
  };
  const rootEntries = entries(checked.root).filter((name) => name !== '.aas-owner.json'
    && !/^\.aas-state-[0-9]{4}\.(json|pending)$/u.test(name));
  const expectedNames = Object.values(checked.directories).map((dir) => path.basename(dir)).sort();
  if (canonical(rootEntries) !== canonical(expectedNames)) fail('ROOT_UNKNOWN_CONTENT');
  for (const role of ['renderer', 'main', 'preload', 'buildCache'])
    if (entries(checked.directories[role]).length !== 0) fail('OUTPUT_UNKNOWN_CONTENT');
  for (const role of names.filter((role) => !['renderer', 'main', 'preload', 'buildCache'].includes(role))) {
    const found = entries(checked.directories[role]);
    if (role === 'reports') {
      if (canonical(found) !== canonical(['manifest.json'])) fail('EVIDENCE_UNKNOWN_CONTENT');
    } else if (found.length) fail('RUN_DIRECTORY_UNKNOWN_CONTENT');
  }
  const manifestPath = path.join(checked.directories.reports, 'manifest.json');
  inspectPath(manifestPath);
  if (fs.statSync(manifestPath).size > 1024 * 1024) fail('MANIFEST_SIZE');
  const text = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(text);
  if (canonical(manifest) !== text.trimEnd()) fail('MANIFEST_NONCANONICAL');
  verifyManifest(manifest, checked, inputPaths, buildConfiguration);
  verifyRunManifest(checked, manifest, states);
  return { layout: checked, manifest };
}

export function verifyInputSnapshot(plan, baseline, manifest, binding) {
  const observed = workspaceSnapshot(plan.repository, baseline.protected.map((item) => item.path));
  if (canonical(observed) !== canonical(baseline)) fail('BUILD_INPUT_WORKSPACE_CHANGED');
  verifyManifest(manifest, plan, manifest.payload.inputs.map((item) => item.path), binding);
}

export function outputInventory(directory) {
  directory = inspectPath(directory);
  if (!fs.lstatSync(directory).isDirectory()) fail('OUTPUT_DIRECTORY_TYPE');
  const records = [];
  function walk(current) {
    for (const name of fs.readdirSync(current).sort()) {
      const file = path.join(current, name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) fail('OUTPUT_LINK_OR_JUNCTION_DENIED');
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) {
        const relative = path.relative(directory, file).split(path.sep).join('/');
        records.push(inputRecord(directory, relative));
      } else fail('OUTPUT_TYPE_UNSUPPORTED');
    }
  }
  walk(directory);
  return validateOutputInventory(records.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function validateOutputRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || Object.keys(record).sort().join(',') !== 'path,sha256,size,type'
    || record.type !== 'file' || typeof record.path !== 'string'
    || !record.path || record.path.length > 240 || record.path.includes(slash)
    || path.posix.isAbsolute(record.path) || path.win32.isAbsolute(record.path)
    || record.path.split('/').some((part) => !part || part === '.' || part === '..')
    || path.posix.normalize(record.path) !== record.path
    || !Number.isSafeInteger(record.size) || record.size < 0
    || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(record.sha256))
    fail('OUTPUT_INVENTORY_INVALID');
  // Use the existing strict Windows lexical policy as well as POSIX segments.
  absolute(`C:/${record.path}`, 'win32');
  if ([...record.path].some((c) => c.charCodeAt(0) < 32))
    fail('OUTPUT_INVENTORY_INVALID');
  return record;
}

export function validateOutputInventory(inventory) {
  if (!Array.isArray(inventory)) fail('OUTPUT_INVENTORY_INVALID');
  // Reuse the canonical data-only shape checks before reading record fields.
  canonical(inventory);
  const seen = new Set();
  return inventory.map((record) => {
    validateOutputRecord(record);
    const key = outputPathKey(record.path);
    if (seen.has(key)) fail('OUTPUT_INVENTORY_DUPLICATE_PATH');
    seen.add(key);
    return record;
  });
}

const outputPathKey = (value) => value.toLowerCase();

export function compareOutputInventory(before, after) {
  before = validateOutputInventory(before);
  after = validateOutputInventory(after);
  const beforeByPath = new Map(before.map((item) => [outputPathKey(item.path), item]));
  const afterByPath = new Map(after.map((item) => [outputPathKey(item.path), item]));
  return {
    added: after.filter((item) => !beforeByPath.has(outputPathKey(item.path))),
    removed: before.filter((item) => !afterByPath.has(outputPathKey(item.path))),
    changed: after.filter((item) => {
      const old = beforeByPath.get(outputPathKey(item.path));
      return old && canonical(old) !== canonical(item);
    }),
  };
}
