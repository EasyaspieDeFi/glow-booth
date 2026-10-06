# Lists and copies photos/videos from cameras that connect over USB as "portable devices"
# (MTP), such as GoPro HERO7 Black and MAX. Windows has no drive letter for these, so we go
# through the Explorer shell namespace. Output is JSON so the app can parse it.
param(
  [string]$Mode,
  [string]$Device = '',
  [string]$Dest = '',
  [string]$ListFile = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$shell = New-Object -ComObject Shell.Application
$pc = $shell.NameSpace(17)

function Get-Devices { $pc.Items() | Where-Object { $_.IsFolder -and -not $_.IsFileSystem } }

function Get-FileName($item) {
  # Explorer may hide extensions in Name; the real file name is in the property system.
  try { $n = $item.ExtendedProperty('System.FileName'); if ($n) { return [string]$n } } catch { }
  return [string]$item.Name
}

function Get-Dcim($dev) {
  foreach ($storage in $dev.GetFolder.Items()) {
    if (-not $storage.IsFolder) { continue }
    $dcim = $storage.GetFolder.Items() | Where-Object { $_.Name -eq 'DCIM' } | Select-Object -First 1
    if (-not $dcim) { continue }
    foreach ($dir in $dcim.GetFolder.Items()) {
      if (-not $dir.IsFolder) { continue }
      foreach ($f in $dir.GetFolder.Items()) {
        if ($f.IsFolder) { continue }
        [pscustomobject]@{ where = "$($storage.Name)/DCIM/$($dir.Name)"; item = $f }
      }
    }
  }
}

if ($Mode -eq 'devices') {
  $out = @()
  foreach ($d in Get-Devices) {
    try {
      foreach ($s in $d.GetFolder.Items()) {
        if ($s.IsFolder -and ($s.GetFolder.Items() | Where-Object { $_.Name -eq 'DCIM' })) { $out += [string]$d.Name; break }
      }
    } catch { }
  }
  ConvertTo-Json -InputObject @($out) -Compress
  exit 0
}

$dev = Get-Devices | Where-Object { $_.Name -eq $Device } | Select-Object -First 1
if (-not $dev) { [Console]::Error.WriteLine('Camera not found. Is it on and plugged in?'); exit 2 }

if ($Mode -eq 'list') {
  $out = @()
  foreach ($e in Get-Dcim $dev) {
    $f = $e.item
    $t = $null
    try { $t = ([DateTime]$f.ModifyDate).ToUniversalTime().ToString('o') } catch { }
    $out += [pscustomobject]@{ name = (Get-FileName $f); size = [int64]$f.Size; time = $t; where = $e.where }
  }
  ConvertTo-Json -InputObject @($out) -Compress
  exit 0
}

if ($Mode -eq 'copy') {
  $want = @{}
  foreach ($k in (Get-Content -Raw -Encoding UTF8 $ListFile | ConvertFrom-Json)) { $want[[string]$k] = $true }
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $destNs = $shell.NameSpace($Dest)
  foreach ($e in Get-Dcim $dev) {
    $name = Get-FileName $e.item
    $key = "$($e.where)|$name"
    if (-not $want.ContainsKey($key)) { continue }
    $target = Join-Path $Dest $name
    if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
    $size = [int64]$e.item.Size
    # 4 = no progress window, 16 = yes to all, 512 = no folder prompt, 1024 = no error dialogs
    $destNs.CopyHere($e.item, 4 + 16 + 512 + 1024)
    # CopyHere returns immediately; wait until the file is fully written.
    $ok = $false
    for ($i = 0; $i -lt 7200; $i++) {
      Start-Sleep -Milliseconds 250
      if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Length -ge $size)) {
        try { $fs = [IO.File]::Open($target, 'Open', 'Read', 'None'); $fs.Close(); $ok = $true; break } catch { }
      }
    }
    Write-Output (ConvertTo-Json -Compress -InputObject ([pscustomobject]@{ key = $key; path = $target; ok = $ok }))
  }
  exit 0
}

[Console]::Error.WriteLine("Unknown mode $Mode")
exit 1
