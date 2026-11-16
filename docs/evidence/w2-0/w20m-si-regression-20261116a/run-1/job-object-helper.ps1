$ErrorActionPreference = 'Stop'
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
