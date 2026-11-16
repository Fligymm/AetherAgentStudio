import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

/**
 * Real Windows process observation with an injectable query runner.
 *
 * This module enumerates processes and evaluates identity/descendant absence.
 * It does not terminate, clean, or authorize anything. A snapshot is not atomic:
 * processes may start or exit between queries, and creation-time resolution is
 * limited by WMI. Only a matching absent-before-and-after identity plus absent
 * descendants is treated as stop evidence.
 */
const ISO = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$/u;
const PROCESS_LIMIT = 10000;

function fail(message) { throw new Error(message); }

const printableName = (name) => typeof name === 'string' && name.length >= 1 && name.length <= 128
  && [...name].every((character) => {
    const code = character.codePointAt(0);
    return code >= 0x20 && code !== 0x7f;
  });

function normalizeProcess(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'creationTime,name,parentPid,pid')
    fail('INVALID_PROCESS_RECORD');
  if (!Number.isSafeInteger(value.pid) || value.pid <= 0
    || !Number.isSafeInteger(value.parentPid) || value.parentPid < 0)
    fail('INVALID_PROCESS_IDENTITY');
  if (value.creationTime !== null
    && (typeof value.creationTime !== 'string' || !ISO.test(value.creationTime)))
    fail('INVALID_PROCESS_CREATION_TIME');
  if (value.name !== null && !printableName(value.name))
    fail('INVALID_PROCESS_NAME');
  return { pid: value.pid, parentPid: value.parentPid,
    creationTime: value.creationTime, name: value.name };
}

export function parseWindowsProcessSnapshot(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 16 * 1024 * 1024)
    fail('PROCESS_SNAPSHOT_SIZE_OR_TYPE');
  let value;
  try { value = JSON.parse(text); } catch { fail('PROCESS_SNAPSHOT_JSON'); }
  const items = Array.isArray(value) ? value : value === null ? [] : [value];
  if (items.length > PROCESS_LIMIT) fail('PROCESS_SNAPSHOT_LIMIT');
  const byPid = new Map();
  for (const item of items) {
    const process = normalizeProcess(item);
    if (byPid.has(process.pid)) fail('DUPLICATE_PROCESS_PID');
    byPid.set(process.pid, process);
  }
  return [...byPid.values()].sort((a, b) => a.pid - b.pid);
}

function defaultRun(script) {
  const executable = path.join(process.env.SystemRoot ?? 'C:/Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(executable,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    });
  if (result.error || result.status !== 0)
    throw new Error('PROCESS_QUERY_FAILED');
  return result.stdout;
}

const QUERY_SCRIPT = `$ErrorActionPreference='Stop';
$items = @(Get-CimInstance -ClassName Win32_Process | Where-Object { $_.ProcessId -gt 0 } | ForEach-Object {
  $created = $null;
  if ($null -ne $_.CreationDate) { $created = $_.CreationDate.ToUniversalTime().ToString('o') }
  [pscustomobject]@{ pid=[int]$_.ProcessId; parentPid=[int]$_.ParentProcessId; creationTime=$created; name=[string]$_.Name }
});
$json = ConvertTo-Json -InputObject $items -Compress -Depth 4;
if ([string]::IsNullOrWhiteSpace($json)) { $json = '[]' }
[Console]::Write($json)`;

export function captureWindowsProcessSnapshot({ run = defaultRun } = {}) {
  const text = run(QUERY_SCRIPT);
  return {
    schema: 'aas-windows-processes/1',
    capturedAt: new Date().toISOString(),
    processes: parseWindowsProcessSnapshot(text),
  };
}

export function descendantsOf(processes, rootPid) {
  const children = new Map();
  for (const process of processes) {
    if (!children.has(process.parentPid)) children.set(process.parentPid, []);
    children.get(process.parentPid).push(process);
  }
  const root = processes.find((process) => process.pid === rootPid);
  if (!root) fail('ROOT_PROCESS_NOT_OBSERVED');
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  const descendants = [];
  const rootCreated = root.creationTime === null ? null : Date.parse(root.creationTime);
  while (queue.length) {
    const parent = queue.shift();
    for (const child of children.get(parent) ?? []) {
      // Windows reuses PIDs. A process that predates the root cannot be its
      // child even when the snapshot currently reports the reused PID as parent.
      const childCreated = child.creationTime === null ? null : Date.parse(child.creationTime);
      if (Number.isFinite(rootCreated) && Number.isFinite(childCreated)
        && childCreated < rootCreated) continue;
      if (seen.has(child.pid)) fail('PROCESS_TREE_CYCLE_OR_DUPLICATE');
      seen.add(child.pid);
      descendants.push(child);
      queue.push(child.pid);
    }
  }
  return { root, descendants };
}

export function identityOf(process) {
  return `${process.pid}:${process.creationTime ?? 'UNKNOWN'}`;
}

/**
 * Compare the pre-stop tree with a later snapshot.
 * A process is the same only when PID and creation time both match. A reused PID
 * with a different creation time is a different process and never counts as the
 * old process stopping or surviving.
 */
export function evaluateStopEvidence({ before, after, rootPid, terminationRequested = false,
  rootExitObserved = false }) {
  if (!Array.isArray(before) || !Array.isArray(after)) fail('PROCESS_SNAPSHOT_REQUIRED');
  if (!Number.isSafeInteger(rootPid) || rootPid <= 0) fail('ROOT_PID_REQUIRED');
  if (typeof terminationRequested !== 'boolean' || typeof rootExitObserved !== 'boolean')
    fail('INVALID_STOP_FLAGS');
  const { root, descendants } = descendantsOf(before, rootPid);
  if (root.creationTime === null)
    return { classification: 'UNKNOWN', rootPresent: false, remaining: [], reason: 'ROOT_CREATION_TIME_UNAVAILABLE' };
  const wanted = new Set([root, ...descendants].map(identityOf));
  const survivors = after.filter((process) => wanted.has(identityOf(process)));
  const rootPresent = survivors.some((process) => process.pid === rootPid);
  let classification;
  if (!survivors.length) {
    if (terminationRequested) classification = 'TERMINATED_ABSENT';
    else if (rootExitObserved) classification = 'STOPPED';
    else classification = 'ABSENT_EXIT_UNOBSERVED';
  } else if (rootPresent) classification = 'ROOT_REMAINS';
  else classification = 'DESCENDANTS_REMAIN';
  return {
    classification,
    rootPresent,
    root: { identity: identityOf(root), name: root.name },
    descendants: descendants.map((process) => ({ identity: identityOf(process), name: process.name })),
    remaining: survivors.map(identityOf),
    reason: survivors.length ? 'PROCESS_IDENTITY_STILL_OBSERVED' : 'PROCESS_IDENTITY_ABSENT',
    observedBefore: 1 + descendants.length,
    observedAfter: after.length,
    terminationRequested,
    rootExitObserved,
  };
}

export const WINDOWS_PROCESS_LIMITATIONS = Object.freeze([
  'snapshot-not-atomic',
  'wmi-creation-time-resolution',
  'pid-reuse-distinguished-by-creation-time',
  'observer-does-not-use-job-object',
  'query-success-for-one-instant-only',
]);