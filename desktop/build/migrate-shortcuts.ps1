[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [Parameter(Mandatory = $true)][string]$AppExe,
  [Parameter(Mandatory = $true)][string]$DesktopDir,
  [Parameter(Mandatory = $true)][string]$ProgramsDir,
  [string]$NewStartMenuLink = '',
  [string]$OldStartMenuLink = '',
  [string]$SnapshotFile = '',
  [string]$PreviousInstallDir = '',
  [string]$VerifyLink = '',
  [switch]$CaptureOnly,
  [switch]$CreateMissing,
  [switch]$SkipDesktop,
  [switch]$RemoveRepairOnly,
  [switch]$RemoveAppOnly
)
$ErrorActionPreference = 'Stop'
function Get-NormalPath([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value) -or -not [IO.Path]::IsPathRooted($Value)) { return '' }
  return [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($Value)).TrimEnd('\', '/')
}
$resolvedInstall = Get-NormalPath $InstallDir
$resolvedExe = Get-NormalPath $AppExe
$resolvedPrevious = $resolvedInstall
if ($PreviousInstallDir) {
  $resolvedPrevious = Get-NormalPath $PreviousInstallDir
  if (-not $resolvedPrevious) { throw '旧安装目录无效，未迁移任何快捷方式。' }
}
$brands = @('生姜自媒体', '墨笔出海', 'REIGNIX', '墨鲤')
$allowedExeNames = @($brands | ForEach-Object { $_ + '.exe' })
if (-not $resolvedInstall -or -not $resolvedExe -or [IO.Path]::GetDirectoryName($resolvedExe) -ine $resolvedInstall -or $allowedExeNames -inotcontains [IO.Path]::GetFileName($resolvedExe)) {
  throw '安装目录或目标程序无效，未迁移任何快捷方式。'
}
if (-not $CaptureOnly -and -not (Test-Path -LiteralPath $resolvedExe -PathType Leaf)) { throw '目标程序不存在，未迁移任何快捷方式。' }
function Test-OwnedRoot([string]$Target, [string]$Root) {
  $resolved = Get-NormalPath $Target
  return $resolved -and [IO.Path]::GetDirectoryName($resolved) -ieq $Root -and $allowedExeNames -icontains [IO.Path]::GetFileName($resolved)
}
function Test-OwnedTarget([string]$Target) { return Test-OwnedRoot $Target $resolvedInstall }
$desktopRoot = Get-NormalPath $DesktopDir
$programsRoot = Get-NormalPath $ProgramsDir
if (-not $desktopRoot -or -not $programsRoot) { throw '快捷方式目录无效。' }
if (-not $NewStartMenuLink) { $NewStartMenuLink = Join-Path $programsRoot '墨鲤.lnk' }
$newMenu = Get-NormalPath $NewStartMenuLink
if (-not $newMenu.StartsWith($programsRoot + '\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($newMenu) -ine '墨鲤.lnk') { throw '新开始菜单位置无效。' }
$desktopPaths = @($brands | ForEach-Object { Join-Path $desktopRoot ($_ + '.lnk') })
$menuPaths = @($brands | ForEach-Object { Join-Path $programsRoot ($_ + '.lnk'); Join-Path $programsRoot ($_ + '\' + $_ + '.lnk') }) + @($newMenu)
if ($OldStartMenuLink) {
  $oldMenu = Get-NormalPath $OldStartMenuLink
  if ($oldMenu -and $oldMenu.StartsWith($programsRoot + '\',[StringComparison]::OrdinalIgnoreCase) -and @($brands | ForEach-Object { $_ + '.lnk' }) -icontains [IO.Path]::GetFileName($oldMenu)) { $menuPaths += $oldMenu }
}
$allPaths = @($desktopPaths + $menuPaths | Select-Object -Unique)
$shell = New-Object -ComObject WScript.Shell
$failed = $false
function Read-Owned([string]$LinkPath, [switch]$IncludePrevious) {
  if (-not (Test-Path -LiteralPath $LinkPath -PathType Leaf)) { return $null }
  $link = $shell.CreateShortcut($LinkPath)
  if ((Test-OwnedTarget $link.TargetPath) -or ($IncludePrevious -and (Test-OwnedRoot $link.TargetPath $resolvedPrevious))) { return @{path=$LinkPath;target=$link.TargetPath;arguments=[string]$link.Arguments} }
  return $null
}
try {
  if ($VerifyLink) {
    $candidate = Get-NormalPath $VerifyLink
    if ($allPaths -icontains $candidate -and (Read-Owned $candidate)) { exit 0 }
    exit 3
  }
  if ($CaptureOnly) {
    if (-not $SnapshotFile) { throw '缺少快捷方式快照位置。' }
    if ($resolvedPrevious -ine $resolvedInstall) {
      $existing = @($allowedExeNames | Where-Object { Test-Path -LiteralPath (Join-Path $resolvedPrevious $_) -PathType Leaf })
      if ($existing.Count -eq 0) { throw '旧安装程序不存在，未扩大快捷方式所有权范围。' }
    }
    $records = @($allPaths | ForEach-Object { $record = Read-Owned $_ -IncludePrevious; if ($record) { $record } })
    @{schema=2;install=$resolvedInstall;previousInstall=$resolvedPrevious;desktop=$desktopRoot;programs=$programsRoot;records=$records} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $SnapshotFile -Encoding UTF8
    exit 0
  }
  if ($RemoveRepairOnly) {
    $repairTargets = @($resolvedInstall, $resolvedPrevious) | ForEach-Object { Join-Path $_ 'resources\vendor\whisper\vc_redist.x64.exe' }
    foreach ($brand in $brands) {
      $repairPath = Join-Path $programsRoot ($brand + ' - 修复口播转写组件.lnk')
      if (Test-Path -LiteralPath $repairPath -PathType Leaf) {
        if ($repairTargets -icontains (Get-NormalPath $shell.CreateShortcut($repairPath).TargetPath)) { Remove-Item -LiteralPath $repairPath }
      }
    }
    exit 0
  }
  if ($RemoveAppOnly) {
    foreach ($linkPath in $allPaths) { if (Read-Owned $linkPath) { Remove-Item -LiteralPath $linkPath } }
    exit 0
  }
  $saved = @{}
  if ($SnapshotFile -and (Test-Path -LiteralPath $SnapshotFile -PathType Leaf)) {
    if ((Get-Item -LiteralPath $SnapshotFile).Length -gt 65536) { throw '快捷方式快照过大。' }
    $snapshot = Get-Content -LiteralPath $SnapshotFile -Raw | ConvertFrom-Json
    if ((Get-NormalPath $snapshot.install) -ine $resolvedInstall) { throw '快捷方式快照不属于本安装。' }
    if ($snapshot.schema -eq 2) {
      if ((Get-NormalPath $snapshot.previousInstall) -ine $resolvedPrevious -or (Get-NormalPath $snapshot.desktop) -ine $desktopRoot -or (Get-NormalPath $snapshot.programs) -ine $programsRoot) { throw '快捷方式快照的新旧安装目录或受保护位置不符。' }
    } elseif ($resolvedPrevious -ine $resolvedInstall) { throw '跨目录迁移必须使用绑定新旧安装目录的快照。' }
    foreach ($record in $snapshot.records) {
      $recordPath = Get-NormalPath $record.path
      if ($allPaths -inotcontains $recordPath -or -not ((Test-OwnedTarget $record.target) -or (Test-OwnedRoot $record.target $resolvedPrevious)) -or $record.arguments -isnot [string] -or $record.arguments.Length -gt 8192) { throw '快捷方式快照包含未获授权的记录。' }
      if ($saved.ContainsKey($recordPath)) { throw '快捷方式快照包含重复记录。' }
      $saved[$recordPath] = $record
    }
  }
  function Read-MigrationOwned([string]$LinkPath) {
    $current = Read-Owned $LinkPath
    if ($current) { return $current }
    if (-not $saved.ContainsKey($LinkPath) -or -not (Test-Path -LiteralPath $LinkPath -PathType Leaf)) { return $null }
    $previous = Read-Owned $LinkPath -IncludePrevious
    $record = $saved[$LinkPath]
    # A link edited since capture is not ours to overwrite or delete.
    if ($previous -and (Get-NormalPath $previous.target) -ieq (Get-NormalPath $record.target) -and $previous.arguments -ceq $record.arguments) { return $previous }
    return $null
  }
  $groups = @(@{target=$newMenu;sources=$menuPaths})
  if (-not $SkipDesktop) { $groups += @{target=(Join-Path $desktopRoot '墨鲤.lnk');sources=$desktopPaths} }
  foreach ($group in $groups) {
    try {
      $newPath = $group.target
      $record = Read-MigrationOwned $newPath
      if ((Test-Path -LiteralPath $newPath) -and -not $record) { continue }
      if (-not $record) {
        foreach ($oldPath in $group.sources) {
          $record = Read-MigrationOwned $oldPath
          if (-not $record -and -not (Test-Path -LiteralPath $oldPath) -and $saved.ContainsKey($oldPath)) { $record = $saved[$oldPath] }
          if ($record) { break }
        }
      }
      if (-not $record -and -not $CreateMissing) { continue }
      $arguments = ''; if ($record) { $arguments = [string]$record.arguments }
      $parent = [IO.Path]::GetDirectoryName($newPath)
      if (-not (Test-Path -LiteralPath $parent -PathType Container)) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
      $newLink = $shell.CreateShortcut($newPath)
      $newLink.TargetPath = $resolvedExe; $newLink.WorkingDirectory = $resolvedInstall; $newLink.Arguments = $arguments
      $newLink.IconLocation = $resolvedExe + ',0'; $newLink.Description = '墨鲤 · 故事与影像创作工作站'; $newLink.Save()
      $verified = $shell.CreateShortcut($newPath)
      if ((Get-NormalPath $verified.TargetPath) -ine $resolvedExe -or $verified.Arguments -cne $arguments) { throw '新快捷方式目标或参数校验失败。' }
      foreach ($oldPath in $group.sources) {
        # Exact owned .lnk only: no glob/recursive delete, and never delete the new link itself.
        if ($oldPath -ine $newPath -and (Read-MigrationOwned $oldPath)) { Remove-Item -LiteralPath $oldPath }
      }
    } catch { $failed = $true; Write-Warning '某个快捷方式无法安全迁移，已保留原文件以便处理。' }
  }
} finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
if ($failed) { exit 2 }
