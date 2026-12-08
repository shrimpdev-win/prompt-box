param([string]$Installer = '')
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $workspace 'package.json') | ConvertFrom-Json).version
$bundle = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $workspace 'src-tauri/tauri.conf.json') | ConvertFrom-Json).bundle
if (-not $Installer) { $Installer = Join-Path $workspace "src-tauri/target/release/bundle/nsis/PromptBox_${version}_x64-setup.exe" }
$installerInfo = (Get-Item -LiteralPath $Installer).VersionInfo
if ($installerInfo.Comments -notlike '*PromptBox*') { throw 'Installer Comments must include PromptBox.' }
if ([string]::IsNullOrWhiteSpace($bundle.copyright) -or $installerInfo.LegalCopyright -cne $bundle.copyright) {
  throw "Installer LegalCopyright mismatch: expected '$($bundle.copyright)', found '$($installerInfo.LegalCopyright)'."
}
if ([string]::IsNullOrWhiteSpace($bundle.publisher) -or $installerInfo.CompanyName -cne $bundle.publisher) {
  throw "Installer CompanyName mismatch: expected '$($bundle.publisher)', found '$($installerInfo.CompanyName)'."
}
$binary = Join-Path $workspace 'src-tauri/target/release/prompt-box.exe'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PromptBoxIconResources {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  public static extern uint ExtractIconEx(string file, int index, IntPtr large, IntPtr small, uint count);
}
'@
$artifact = Join-Path $workspace 'qa-artifacts'
New-Item -ItemType Directory -Path $artifact -Force | Out-Null
$results = foreach ($file in @($Installer, $binary)) {
  $resolved = (Resolve-Path -LiteralPath $file).Path
  $metadata = (Get-Item -LiteralPath $resolved).VersionInfo
  if ($metadata.ProductName -ne 'PromptBox') { throw "Missing product name: $resolved" }
  if (-not $metadata.FileDescription) { throw "Missing file description: $resolved" }
  if ($metadata.ProductVersion -cne $version -and $metadata.ProductVersion -cne "$version.0") {
    throw "Wrong version '$($metadata.ProductVersion)' for $resolved (expected '$version' or '$version.0')."
  }
  $iconCount = [PromptBoxIconResources]::ExtractIconEx($resolved, -1, [IntPtr]::Zero, [IntPtr]::Zero, 0)
  if ($iconCount -lt 1) { throw "No embedded icon: $resolved" }
  $icon = [Drawing.Icon]::ExtractAssociatedIcon($resolved)
  $bitmap = $icon.ToBitmap()
  try { $bitmap.Save((Join-Path $artifact ((Split-Path $resolved -Leaf) + '.icon.png')), [Drawing.Imaging.ImageFormat]::Png) }
  finally { $bitmap.Dispose(); $icon.Dispose() }
  [pscustomobject]@{ file=$resolved; version=$metadata.ProductVersion; description=$metadata.FileDescription; product=$metadata.ProductName; iconGroups=$iconCount; comments=$metadata.Comments }
}
$results | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $artifact 'installer-metadata.json') -Encoding UTF8
$results | ConvertTo-Json
