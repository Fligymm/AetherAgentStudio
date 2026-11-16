[CmdletBinding()]
param(
  [string]$Repository = '',
  [string]$RootParent = $env:PUBLIC,
  [int]$StartupTimeoutMs = 45000
)

$ErrorActionPreference = 'Stop'
if (-not $Repository) {
  $scriptDirectory = if ($PSScriptRoot) {
    $PSScriptRoot
  } elseif ($MyInvocation.MyCommand.Path) {
    Split-Path -Parent $MyInvocation.MyCommand.Path
  } else {
    (Get-Location).Path
  }
  $Repository = (Resolve-Path (Join-Path $scriptDirectory '..\..')).Path
}
$Repository = (Resolve-Path $Repository).Path
$evidenceId = 'p11-standard-user-' + (Get-Date -Format 'yyyyMMdd') + 'a'
$targetEvidenceRoot = Join-Path $Repository ('docs\evidence\p1-1\' + $evidenceId)
$suffix = 0
while (Test-Path $targetEvidenceRoot) {
  $suffix += 1
  $targetEvidenceRoot = Join-Path $Repository ('docs\evidence\p1-1\p11-standard-user-' + (Get-Date -Format 'yyyyMMdd') + [char](97 + $suffix))
}

$required = @(
  (Join-Path $Repository 'dist-electron\electron\main'),
  (Join-Path $Repository 'dist-electron\shared'),
  (Join-Path $Repository 'dist-electron\electron\preload\preload.cjs'),
  (Join-Path $Repository 'dist\renderer\index.html'),
  (Join-Path $Repository 'node_modules\zod'),
  (Join-Path $Repository 'node_modules\electron\dist\electron.exe'),
  (Join-Path $Repository 'scripts\isolation\electron-standard-user-acl.mjs')
)
foreach ($item in $required) {
  if (-not (Test-Path $item)) { throw "P1_1_BUILD_REQUIRED: $item" }
}
if (-not (Test-Path $RootParent)) { New-Item -ItemType Directory -Path $RootParent -Force | Out-Null }

$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$userName = 'AetherP11S' + $id
$root = Join-Path $RootParent ('aether-p11-' + $id)
$appRoot = Join-Path $root 'app'
$electronRoot = Join-Path $root 'electron'
$userData = Join-Path $appRoot 'userData'
$sessionData = Join-Path $appRoot 'sessionData'
$evidenceRoot = Join-Path $root 'evidence'
$outputFile = Join-Path $evidenceRoot 'p11-standard-user.json'
$created = $false
$user = $null
$process = $null
$runExit = 3
$plainPassword = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
$securePassword = ConvertTo-SecureString $plainPassword -AsPlainText -Force

function Invoke-Icacls {
  param([string[]]$Arguments)
  & (Join-Path $env:SystemRoot 'System32\icacls.exe') @Arguments | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "ICACLS_FAILED: $($Arguments -join ' ')" }
}

function Set-AclTree {
  param([string]$Path, [string]$Rights)
  Invoke-Icacls @($Path, '/inheritance:r')
  Invoke-Icacls @($Path, '/grant:r', "${adminSid}:(OI)(CI)F", "${systemSid}:(OI)(CI)F", "${userSid}:(OI)(CI)$Rights", '/T', '/C', '/Q')
}

try {
  New-Item -ItemType Directory -Path $appRoot, $electronRoot, $userData, $sessionData, $evidenceRoot -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $appRoot 'main\electron\main'), (Join-Path $appRoot 'main\shared'), (Join-Path $appRoot 'preload'), (Join-Path $appRoot 'renderer'), (Join-Path $appRoot 'node_modules') -Force | Out-Null
  Copy-Item (Join-Path $Repository 'dist-electron\electron\main\*') (Join-Path $appRoot 'main\electron\main') -Recurse -Force
  Copy-Item (Join-Path $Repository 'dist-electron\shared\*') (Join-Path $appRoot 'main\shared') -Recurse -Force
  Copy-Item (Join-Path $Repository 'dist-electron\electron\preload\preload.cjs') (Join-Path $appRoot 'preload\preload.cjs') -Force
  Copy-Item (Join-Path $Repository 'dist\renderer\*') (Join-Path $appRoot 'renderer') -Recurse -Force
  Copy-Item (Join-Path $Repository 'node_modules\zod') (Join-Path $appRoot 'node_modules\zod') -Recurse -Force
  Copy-Item (Join-Path $Repository 'node_modules\electron\dist\*') $electronRoot -Recurse -Force

  $user = New-LocalUser -Name $userName -Password $securePassword -AccountNeverExpires -PasswordNeverExpires -Description 'Temporary P1-1 standard-user ACL probe' -ErrorAction Stop
  $created = $true
  Add-LocalGroupMember -Group (Get-LocalGroup -SID 'S-1-5-32-545') -Member $userName -ErrorAction Stop
  $credential = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$userName", $securePassword)
  $userSid = "*$($user.SID.Value)"
  $adminSid = '*S-1-5-32-544'
  $systemSid = '*S-1-5-18'

  # Only the isolated root is touched. app/electron are read-only for the
  # standard user; userData/sessionData/evidence are writable. Removing
  # inheritance and granting /T in one call leaves existing files with an
  # empty DACL on this Windows version, so grant the tree explicitly.
  Invoke-Icacls @($root, '/inheritance:r', '/grant:r', "${adminSid}:(OI)(CI)F", "${systemSid}:(OI)(CI)F", "${userSid}:(OI)(CI)M")
  Set-AclTree -Path $appRoot -Rights 'RX'
  Set-AclTree -Path $electronRoot -Rights 'RX'
  Set-AclTree -Path $userData -Rights 'M'
  Set-AclTree -Path $sessionData -Rights 'M'
  Set-AclTree -Path $evidenceRoot -Rights 'M'

  $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
  $powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $nodeScript = Join-Path $Repository 'scripts\isolation\electron-standard-user-acl.mjs'
  $argumentLine = '"' + $nodeScript + '" --root "' + $appRoot + '" --electron "' + (Join-Path $electronRoot 'electron.exe') + '" --output "' + $outputFile + '" --repo "' + $Repository + '" --no-sandbox --startup-timeout-ms ' + $StartupTimeoutMs
  $process = Start-Process -FilePath $nodePath -Credential $credential -LoadUserProfile -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -ArgumentList $argumentLine
  if (-not $process.WaitForExit(240000)) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    throw "P1_1_PROBE_TIMEOUT"
  }
  $runExit = $process.ExitCode
  if (-not (Test-Path $outputFile)) { throw 'P1_1_EVIDENCE_MISSING' }
  if ($null -eq $runExit) {
    $probeEvidence = Get-Content $outputFile -Raw -Encoding utf8 | ConvertFrom-Json
    $runExit = if ($probeEvidence.result -eq 'PASS') { 0 } else { 3 }
  }
  New-Item -ItemType Directory -Path $targetEvidenceRoot -Force | Out-Null
  Copy-Item $outputFile (Join-Path $targetEvidenceRoot 'evidence.json') -Force

  Write-Output ('P1_1_USER=' + $userName)
  Write-Output ('P1_1_SID=' + $user.SID.Value)
  Write-Output ('P1_1_EXIT=' + $runExit)
  Write-Output ('P1_1_EVIDENCE=' + (Join-Path $targetEvidenceRoot 'evidence.json'))
  Get-Content (Join-Path $targetEvidenceRoot 'evidence.json') -Encoding utf8 | Select-String -Pattern '"result"|"reason"|"standardUser"|"appReadOnly"|"userDataWritable"|"noBroadAcl"|"databasePresent"|"databaseWritable"|"pageSeen"|"cleanExit"' | ForEach-Object { $_.Line }
} finally {
  if ($process -and -not $process.HasExited) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
  }
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $owned = Get-Process -IncludeUserName -ErrorAction SilentlyContinue |
      Where-Object { $_.UserName -eq "$env:COMPUTERNAME\$userName" }
    if (-not $owned) { break }
    $owned | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
  }
  if ($created) {
    try { Remove-LocalUser -Name $userName -ErrorAction Stop } catch { Write-Warning "P1_1_REMOVE_USER_FAILED: $($_.Exception.Message)" }
    $profilePath = Join-Path (Join-Path $env:SystemDrive 'Users') $userName
    try {
      $profile = Get-CimInstance Win32_UserProfile -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalPath -eq $profilePath }
      if ($profile) { Remove-CimInstance -InputObject $profile -ErrorAction Stop }
    } catch { Write-Warning "P1_1_REMOVE_PROFILE_FAILED: $($_.Exception.Message)" }
    if (Test-Path $profilePath) {
      try { Remove-Item $profilePath -Recurse -Force -ErrorAction Stop } catch { Write-Warning "P1_1_REMOVE_PROFILE_DIR_FAILED: $($_.Exception.Message)" }
    }
  }
  if (Test-Path $root) {
    try {
      & (Join-Path $env:SystemRoot 'System32\icacls.exe') $root /reset /T /C /Q 2>$null | Out-Null
      & (Join-Path $env:SystemRoot 'System32\icacls.exe') $root /grant:r '*S-1-5-32-544:(OI)(CI)F' /T /C /Q 2>$null | Out-Null
    } catch { }
    try { Remove-Item $root -Recurse -Force -ErrorAction Stop } catch { Write-Warning "P1_1_REMOVE_ROOT_FAILED: $($_.Exception.Message)" }
  }
}

exit $runExit