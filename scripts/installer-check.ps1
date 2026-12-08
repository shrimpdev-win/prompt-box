param(
  [string]$BaselineInstaller = 'src-tauri/target/release/bundle/nsis/PromptBox Quality_0.1.0_x64-setup.exe',
  [string]$Installer = ''
)
$ErrorActionPreference = 'Stop'
$workspace = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $Installer) {
  $version = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $workspace 'package.json') | ConvertFrom-Json).version
  $Installer = 'src-tauri/target/release/bundle/nsis/PromptBox Quality_' + $version + '_x64-setup.exe'
}
$installDir = [System.IO.Path]::GetFullPath((Join-Path $workspace 'qa-artifacts\installed-app'))
if (-not $installDir.StartsWith((Join-Path $workspace 'qa-artifacts\'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Install target escaped the QA workspace.' }
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PromptBox Quality'
$preferences = 'HKCU:\Software\promptbox\PromptBox Quality'
$hadPreferences = Test-Path -LiteralPath $preferences
if (Test-Path -LiteralPath $registry) { throw 'A Quality installation already exists; refusing to replace an unknown install.' }
if (Get-Process prompt-box-quality -ErrorAction SilentlyContinue) { throw 'Close the Quality runner before testing the installer.' }
$baseline = (Resolve-Path -LiteralPath (Join-Path $workspace $BaselineInstaller)).Path
$next = (Resolve-Path -LiteralPath (Join-Path $workspace $Installer)).Path
$data = Join-Path $env:APPDATA 'com.promptbox.quality'
$library = Join-Path $data 'library.json'
if (-not (Test-Path -LiteralPath $library)) { throw 'Run the native checks first to create the isolated Quality data.' }
$originalHash = (Get-FileHash -LiteralPath $library).Hash
$marker = Join-Path $data ('installer-preservation-' + [Guid]::NewGuid().ToString('N') + '.txt')
[System.IO.File]::WriteAllText($marker, 'preserve this QA data')
$binary = Join-Path $installDir 'prompt-box-quality.exe'
function Install([string]$file) {
  $process = Start-Process -FilePath $file -ArgumentList @('/S', '/NS', ('/D=' + $installDir)) -WindowStyle Hidden -PassThru
  if (-not $process.WaitForExit(120000)) { throw 'Installer did not finish in 120 seconds.' }
  if ($process.ExitCode -ne 0) { throw ('Installer exit code: ' + $process.ExitCode) }
  if (-not (Test-Path -LiteralPath $binary)) { throw 'Installed binary is missing.' }
}
function AssertPreserved([string]$hash) {
  if ((Get-FileHash -LiteralPath $library).Hash -ne $hash) { throw 'The installer changed the library.' }
  if (-not (Test-Path -LiteralPath $marker)) { throw 'The installer removed the QA data marker.' }
}
Install $baseline
AssertPreserved $originalHash
$baselineVersion = (Get-Item -LiteralPath $binary).VersionInfo.FileVersion
Install $next
AssertPreserved $originalHash
$nextVersion = (Get-Item -LiteralPath $binary).VersionInfo.FileVersion
if ([Version]$nextVersion -le [Version]$baselineVersion) { throw 'This was not a version upgrade.' }
$oldExecutable = $env:PROMPTBOX_NATIVE_EXE
try {
  $env:PROMPTBOX_NATIVE_EXE = $binary
  & node (Join-Path $workspace 'scripts/native-check.mjs') --skip-build
  if ($LASTEXITCODE -ne 0) { throw 'Installed app native checks failed.' }
} finally { $env:PROMPTBOX_NATIVE_EXE = $oldExecutable }
$afterRunHash = (Get-FileHash -LiteralPath $library).Hash
$uninstaller = Join-Path $installDir 'uninstall.exe'
if (-not (Test-Path -LiteralPath $uninstaller)) { throw 'Uninstaller missing.' }
$process = Start-Process -FilePath $uninstaller -ArgumentList @('/S') -WindowStyle Hidden -PassThru
if (-not $process.WaitForExit(120000)) { throw 'Uninstaller did not finish.' }
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ((Test-Path -LiteralPath $binary) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $registry)) { throw 'Uninstall did not remove binary and registration.' }
AssertPreserved $afterRunHash
Remove-Item -LiteralPath $marker
if (-not $hadPreferences -and (Test-Path -LiteralPath $preferences)) {
  $savedLocation = (Get-ItemProperty -LiteralPath $preferences).'(default)'
  if ($savedLocation -eq $installDir) { Remove-Item -LiteralPath $preferences }
}
$report = @{ result='passed'; baseline=$baselineVersion; upgraded=$nextVersion; installDir=$installDir; libraryPreserved=$true; verifiedAt=[DateTime]::UtcNow.ToString('o') }
$report | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $workspace 'qa-artifacts\installer-results.json') -Encoding UTF8
$report | ConvertTo-Json
