/* global Buffer */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { inspectPath } from './infrastructure.mjs';

/**
 * Windows Job Object supervisor for lifecycle experiments.
 *
 * A long-lived PowerShell helper creates a job object before the target is
 * spawned, then either launches a suspended process and assigns it before
 * resuming, or assigns an already-spawned PID. Once assigned, descendants
 * inherit the job unless they explicitly break away. The helper exposes
 * active-process accounting and can terminate the whole job by handle.
 *
 * Limitations:
 *  - the legacy assign(pid) path is after spawn and can miss pre-assignment
 *    descendants; launch() is the pre-assignment path;
 *  - a process can create a breakaway child if the job allows it;
 *  - this is isolation evidence, not production launch authorization.
 */

const HELPER_NAME = 'job-object-helper.ps1';
const MAX_LINE = 16 * 1024;

const HELPER = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class AasJobApi {
  [StructLayout(LayoutKind.Sequential)]
  public struct BasicAccounting {
    public long TotalUserTime;
    public long TotalKernelTime;
    public long ThisPeriodTotalUserTime;
    public long ThisPeriodTotalKernelTime;
    public uint TotalPageFaultCount;
    public uint TotalProcesses;
    public uint ActiveProcesses;
    public uint TotalTerminatedProcesses;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct BasicLimit {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct IoCounters {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct ExtendedLimit {
    public BasicLimit BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct StartupInfo {
    public uint cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public uint dwX;
    public uint dwY;
    public uint dwXSize;
    public uint dwYSize;
    public uint dwXCountChars;
    public uint dwYCountChars;
    public uint dwFillAttribute;
    public uint dwFlags;
    public ushort wShowWindow;
    public ushort cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct ProcessInformation {
    public IntPtr hProcess;
    public IntPtr hThread;
    public uint dwProcessId;
    public uint dwThreadId;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CreateProcess(string applicationName, string commandLine,
    IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint creationFlags,
    IntPtr environment, string currentDirectory, ref StartupInfo startupInfo,
    out ProcessInformation processInformation);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint ResumeThread(IntPtr thread);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr process, uint exitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr CreateJobObject(IntPtr attributes, string name);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetInformationJobObject(IntPtr job, int infoClass,
    ref ExtendedLimit info, uint length);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool QueryInformationJobObject(IntPtr job, int infoClass,
    out BasicAccounting info, uint length, IntPtr returned);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateJobObject(IntPtr job, uint exitCode);

  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr handle);

  public static IntPtr CreateKillOnClose(out int error) {
    error = 0;
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) { error = Marshal.GetLastWin32Error(); return IntPtr.Zero; }
    var limit = new ExtendedLimit();
    limit.BasicLimitInformation.LimitFlags = 0x00002000;
    uint size = (uint)Marshal.SizeOf(typeof(ExtendedLimit));
    if (!SetInformationJobObject(job, 9, ref limit, size)) {
      error = Marshal.GetLastWin32Error();
      CloseHandle(job);
      return IntPtr.Zero;
    }
    return job;
  }
}
'@
$lastError = 0
$job = [AasJobApi]::CreateKillOnClose([ref]$lastError)
if ($job -eq [IntPtr]::Zero) {
  [Console]::Out.WriteLine(('{"id":0,"op":"ready","ok":false,"active":0,"error":"JOB_CREATE_FAILED_' + $lastError + '"}'))
  exit 1
}
function Reply([int]$id, [string]$op, [bool]$ok, [int]$active, [string]$error, [int]$processId = 0, [int]$exitCode = -1) {
  $payload = [ordered]@{ id = $id; op = $op; ok = $ok; active = $active }
  if ($processId -gt 0) { $payload.pid = $processId }
  if ($exitCode -ge 0) { $payload.exitCode = $exitCode }
  if ($error) { $payload.error = $error }
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
Reply 0 'ready' $true 0 $null
function Quote([string]$value) {
  if ($value -match '[\s"]') { return '"' + ($value -replace '"', '\"') + '"' }
  return $value
}
:loop while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Trim().Split(' ')
  if ($parts.Count -lt 2) { Reply 0 'invalid' $false 0 'JOB_COMMAND_INVALID'; continue }
  $id = 0
  if (-not [int]::TryParse($parts[0], [ref]$id)) { Reply 0 'invalid' $false 0 'JOB_ID_INVALID'; continue }
  switch ($parts[1]) {
    'LAUNCH' {
      if ($parts.Count -ne 3) { Reply $id 'launch' $false 0 'JOB_LAUNCH_SPEC_INVALID'; continue }
      try {
        $json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))
        $spec = $json | ConvertFrom-Json
        if (-not $spec.executable -or -not ($spec.executable -is [string])) {
          Reply $id 'launch' $false 0 'JOB_LAUNCH_SPEC_INVALID'; continue
        }
        $args = @()
        if ($null -ne $spec.args) { $args = @($spec.args) }
        $commandLine = (Quote ([string]$spec.executable)) + ' ' + (($args | ForEach-Object { Quote ([string]$_) }) -join ' ')
        $cwd = if ($spec.cwd) { [string]$spec.cwd } else { $null }
        $envBlock = [IntPtr]::Zero
        if ($null -ne $spec.env) {
          $pairs = @()
          foreach ($property in $spec.env.PSObject.Properties) {
            $pairs += ([string]$property.Name + '=' + [string]$property.Value)
          }
          $envBytes = [Text.Encoding]::Unicode.GetBytes((($pairs -join ([string][char]0)) + [char]0 + [char]0))
          $envBlock = [Runtime.InteropServices.Marshal]::AllocHGlobal($envBytes.Length)
          [Runtime.InteropServices.Marshal]::Copy($envBytes, 0, $envBlock, $envBytes.Length)
        }
        $startup = New-Object AasJobApi+StartupInfo
        $startup.cb = [uint32][Runtime.InteropServices.Marshal]::SizeOf($startup)
        $processInfo = New-Object AasJobApi+ProcessInformation
        $created = [AasJobApi]::CreateProcess([string]$spec.executable, $commandLine, [IntPtr]::Zero,
          [IntPtr]::Zero, $false, 0x404, $envBlock, $cwd, [ref]$startup, [ref]$processInfo)
        if (-not $created) {
          Reply $id 'launch' $false 0 ('JOB_LAUNCH_FAILED_' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
          continue
        }
        try {
          $assigned = [AasJobApi]::AssignProcessToJobObject($job, $processInfo.hProcess)
          if (-not $assigned) {
            [void][AasJobApi]::TerminateProcess($processInfo.hProcess, 1)
            Reply $id 'launch' $false 0 'JOB_ASSIGN_FAILED'
            continue
          }
          $info = New-Object AasJobApi+BasicAccounting
          $size = [uint32][Runtime.InteropServices.Marshal]::SizeOf($info)
          $queried = [AasJobApi]::QueryInformationJobObject($job, 1, [ref]$info, $size, [IntPtr]::Zero)
          if (-not $queried) {
            [void][AasJobApi]::TerminateProcess($processInfo.hProcess, 1)
            Reply $id 'launch' $false 0 'JOB_QUERY_FAILED'
            continue
          }
          $resumed = [AasJobApi]::ResumeThread($processInfo.hThread)
          if ($resumed -eq [uint32]::MaxValue) {
            [void][AasJobApi]::TerminateProcess($processInfo.hProcess, 1)
            Reply $id 'launch' $false 0 'JOB_RESUME_FAILED'
            continue
          }
          Reply $id 'launch' $true ([int]$info.ActiveProcesses) $null ([int]$processInfo.dwProcessId)
        } finally {
          [void][AasJobApi]::CloseHandle($processInfo.hThread)
          [void][AasJobApi]::CloseHandle($processInfo.hProcess)
          if ($envBlock -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::FreeHGlobal($envBlock)
          }
        }
      } catch {
        Reply $id 'launch' $false 0 'JOB_LAUNCH_SPEC_INVALID'
      }
    }
    'STATUS' {
      if ($parts.Count -ne 3) { Reply $id 'status' $false 0 'JOB_STATUS_PID_INVALID'; continue }
      $pidValue = 0
      if (-not [int]::TryParse($parts[2], [ref]$pidValue) -or $pidValue -le 0) {
        Reply $id 'status' $false 0 'JOB_STATUS_PID_INVALID'; continue
      }
      $process = [AasJobApi]::OpenProcess(0x1000, $false, [uint32]$pidValue)
      if ($process -eq [IntPtr]::Zero) {
        Reply $id 'status' $true 0 $null 0 0; continue
      }
      $exitCode = 0
      $ok = [AasJobApi]::GetExitCodeProcess($process, [ref]$exitCode)
      [void][AasJobApi]::CloseHandle($process)
      if (-not $ok) { Reply $id 'status' $false 0 'JOB_STATUS_QUERY_FAILED'; continue }
      $active = if ($exitCode -eq 259) { 1 } else { 0 }
      Reply $id 'status' $true $active $null 0 ([int]$exitCode)
    }
    'ASSIGN' {
      $pidValue = 0
      if ($parts.Count -ne 3 -or -not [int]::TryParse($parts[2], [ref]$pidValue) -or $pidValue -le 0) {
        Reply $id 'assign' $false 0 'JOB_PID_INVALID'; continue
      }
      $process = [AasJobApi]::OpenProcess(0x0101, $false, [uint32]$pidValue)
      if ($process -eq [IntPtr]::Zero) {
        Reply $id 'assign' $false 0 'JOB_OPEN_PROCESS_FAILED'; continue
      }
      try {
        $ok = [AasJobApi]::AssignProcessToJobObject($job, $process)
        if (-not $ok) { Reply $id 'assign' $false 0 'JOB_ASSIGN_FAILED'; continue }
      } finally {
        [void][AasJobApi]::CloseHandle($process)
      }
      $info = New-Object AasJobApi+BasicAccounting
      $size = [uint32][Runtime.InteropServices.Marshal]::SizeOf($info)
      $queried = [AasJobApi]::QueryInformationJobObject($job, 1, [ref]$info, $size, [IntPtr]::Zero)
      if (-not $queried) { Reply $id 'assign' $false 0 'JOB_QUERY_FAILED'; continue }
      Reply $id 'assign' $true ([int]$info.ActiveProcesses) $null
    }
    'QUERY' {
      $info = New-Object AasJobApi+BasicAccounting
      $size = [uint32][Runtime.InteropServices.Marshal]::SizeOf($info)
      $queried = [AasJobApi]::QueryInformationJobObject($job, 1, [ref]$info, $size, [IntPtr]::Zero)
      if (-not $queried) { Reply $id 'query' $false 0 'JOB_QUERY_FAILED'; continue }
      Reply $id 'query' $true ([int]$info.ActiveProcesses) $null
    }
    'TERMINATE' {
      $ok = [AasJobApi]::TerminateJobObject($job, 1)
      if (-not $ok) { Reply $id 'terminate' $false 0 'JOB_TERMINATE_FAILED'; continue }
      Reply $id 'terminate' $true 0 $null
    }
    'CLOSE' {
      Reply $id 'close' $true 0 $null
      break loop
    }
    default { Reply $id 'invalid' $false 0 'JOB_COMMAND_UNKNOWN' }
  }
}
[void][AasJobApi]::CloseHandle($job)
`;

const fixed = (value, pattern, fallback) =>
  (typeof value === 'string' && pattern.test(value) ? value : fallback);

export function parseJobObjectReply(line) {
  let value;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Number.isSafeInteger(value.id) || value.id < 0
    || !['ready', 'assign', 'query', 'terminate', 'launch', 'status', 'close', 'invalid'].includes(value.op)
    || typeof value.ok !== 'boolean'
    || !Number.isSafeInteger(value.active) || value.active < 0) return null;
  if (value.pid !== undefined && (!Number.isSafeInteger(value.pid) || value.pid <= 0)) return null;
  if (value.exitCode !== undefined
    && (!Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 0xffffffff)) return null;
  if (value.error !== undefined && typeof value.error !== 'string') return null;
  return Object.freeze({
    id: value.id, op: value.op, ok: value.ok, active: value.active,
    ...(value.pid === undefined ? {} : { pid: value.pid }),
    ...(value.exitCode === undefined ? {} : { exitCode: value.exitCode }),
    error: value.error === undefined ? null : fixed(value.error, /^[A-Z0-9_]{1,80}$/u, 'JOB_ERROR'),
  });
}

export async function createJobObjectSupervisor({ directory, timeoutMs = 10000 } = {}) {
  if (process.platform !== 'win32') throw new Error('JOB_OBJECT_WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000)
    throw new Error('JOB_OBJECT_TIMEOUT_INVALID');
  const root = inspectPath(directory);
  if (!fs.lstatSync(root).isDirectory()) throw new Error('JOB_OBJECT_DIRECTORY_INVALID');
  const script = path.join(root, HELPER_NAME);
  fs.writeFileSync(script, HELPER, { flag: 'wx', mode: 0o600 });

  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
  ], {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const waiters = new Map();
  let sequence = 0;
  let stderr = '';
  let exited = false;
  let disposed = false;
  let active = 0;
  let assigned = false;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const timer = setTimeout(() => {
    readyReject(new Error('JOB_OBJECT_HELPER_TIMEOUT'));
    if (!exited) child.kill();
  }, timeoutMs);

  child.stderr.on('data', (chunk) => {
    if (stderr.length < 8192) stderr += chunk.toString('utf8');
  });
  child.once('error', () => readyReject(new Error('JOB_OBJECT_HELPER_SPAWN_FAILED')));
  child.once('exit', () => {
    exited = true;
    readyReject(new Error('JOB_OBJECT_HELPER_EXITED'));
    for (const waiter of waiters.values()) waiter.reject(new Error('JOB_OBJECT_HELPER_EXITED'));
    waiters.clear();
  });
  lines.on('line', (line) => {
    if (line.length === 0 || line.length > MAX_LINE) return;
    const reply = parseJobObjectReply(line);
    if (!reply) return;
    if (reply.op === 'ready') {
      clearTimeout(timer);
      if (reply.ok) readyResolve();
      else readyReject(new Error(reply.error ?? 'JOB_OBJECT_READY_FAILED'));
      return;
    }
    const waiter = waiters.get(reply.id);
    if (!waiter) return;
    waiters.delete(reply.id);
    waiter.resolve(reply);
  });

  const send = (command) => new Promise((resolve, reject) => {
    if (disposed || exited) { reject(new Error('JOB_OBJECT_HELPER_UNAVAILABLE')); return; }
    const id = ++sequence;
    const deadline = setTimeout(() => {
      waiters.delete(id);
      reject(new Error('JOB_OBJECT_COMMAND_TIMEOUT'));
    }, timeoutMs);
    waiters.set(id, {
      resolve: (reply) => { clearTimeout(deadline); resolve(reply); },
      reject: (error) => { clearTimeout(deadline); reject(error); },
    });
    child.stdin.write(`${id} ${command}\n`);
  });

  const query = async () => {
    const reply = await send('QUERY');
    if (!reply.ok) throw new Error(reply.error ?? 'JOB_OBJECT_QUERY_FAILED');
    active = reply.active;
    return { active };
  };
  const assign = async (pid) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('JOB_OBJECT_PID_INVALID');
    const reply = await send(`ASSIGN ${pid}`);
    if (!reply.ok) throw new Error(reply.error ?? 'JOB_OBJECT_ASSIGN_FAILED');
    active = reply.active;
    assigned = true;
    return { active };
  };
  const launch = async ({ executable, args = [], cwd, env } = {}) => {
    if (typeof executable !== 'string' || executable.length === 0 || executable.length > 1024
      || !path.isAbsolute(executable) || !Array.isArray(args) || args.length > 32
      || args.some((arg) => typeof arg !== 'string' || arg.length > 512)
      || (cwd !== undefined && (typeof cwd !== 'string' || !path.isAbsolute(cwd)))
      || (env !== undefined && (env === null || typeof env !== 'object' || Array.isArray(env)
        || Object.entries(env).some(([key, value]) => typeof key !== 'string'
          || key.length === 0 || key.length > 256
          || typeof value !== 'string' || value.length > 8192)))) {
      throw new Error('JOB_OBJECT_LAUNCH_SPEC_INVALID');
    }
    const payload = Buffer.from(JSON.stringify({
      executable, args, ...(cwd === undefined ? {} : { cwd }),
      ...(env === undefined ? {} : { env }),
    })).toString('base64');
    const reply = await send(`LAUNCH ${payload}`);
    if (!reply.ok || !reply.pid) throw new Error(reply.error ?? 'JOB_OBJECT_LAUNCH_FAILED');
    active = reply.active;
    assigned = true;
    return { pid: reply.pid, active };
  };
  const status = async (pid) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('JOB_OBJECT_PID_INVALID');
    const reply = await send(`STATUS ${pid}`);
    if (!reply.ok || reply.exitCode === undefined) throw new Error(reply.error ?? 'JOB_OBJECT_STATUS_FAILED');
    return { active: reply.active, exitCode: reply.exitCode, running: reply.exitCode === 259 };
  };
  const terminate = async () => {
    const reply = await send('TERMINATE');
    if (!reply.ok) throw new Error(reply.error ?? 'JOB_OBJECT_TERMINATE_FAILED');
    active = 0;
    return { active };
  };
  const close = async () => {
    if (disposed) return;
    try {
      if (!exited) await send('CLOSE').catch(() => undefined);
    } finally {
      disposed = true;
      child.stdin.end();
      const closed = await new Promise((resolve) => {
        if (exited) { resolve(true); return; }
        const timer = setTimeout(() => resolve(false), 2000);
        child.once('exit', () => { clearTimeout(timer); resolve(true); });
      });
      if (!closed) child.kill();
    }
  };
  const evidence = () => Object.freeze({
    helper: 'powershell-job-object',
    active, assigned, exited, disposed,
    stderr: fixed(stderr.trim(), /^.{0,200}$/u, ''),
  });

  try {
    await ready;
  } catch (error) {
    clearTimeout(timer);
    if (!exited) child.kill();
    throw error;
  }
  return Object.freeze({
    assign, launch, status, query, terminate, close, evidence,
    get active() { return active; },
    get assigned() { return assigned; },
  });
}