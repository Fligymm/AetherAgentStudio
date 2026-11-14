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
function Reply([int]$id, [string]$op, [bool]$ok, [int]$active, [string]$error) {
  $payload = [ordered]@{ id = $id; op = $op; ok = $ok; active = $active }
  if ($error) { $payload.error = $error }
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
Reply 0 'ready' $true 0 $null
:loop while ($null -ne ($line = [Console]::In.ReadLine())) {
  $parts = $line.Trim().Split(' ')
  if ($parts.Count -lt 2) { Reply 0 'invalid' $false 0 'JOB_COMMAND_INVALID'; continue }
  $id = 0
  if (-not [int]::TryParse($parts[0], [ref]$id)) { Reply 0 'invalid' $false 0 'JOB_ID_INVALID'; continue }
  switch ($parts[1]) {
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
