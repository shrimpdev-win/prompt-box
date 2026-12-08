param([int]$TargetProcessId, [string]$FilePath)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class QualityDialogControls {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wparam, string text);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wparam, IntPtr lparam);
  public static void SetText(int hwnd, string text) { SendMessage(new IntPtr(hwnd), 0x000c, IntPtr.Zero, text); }
  public static void Click(int hwnd) { PostMessage(new IntPtr(hwnd), 0x00f5, IntPtr.Zero, IntPtr.Zero); }
}
'@
$processCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $TargetProcessId)
$saveCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'PromptBox QA export')
$openCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'PromptBox QA import')
$classCondition = New-Object System.Windows.Automation.OrCondition($saveCondition, $openCondition)
$condition = New-Object System.Windows.Automation.AndCondition($processCondition, $classCondition)
$deadline = [DateTime]::UtcNow.AddSeconds(20)
$dialog = $null
while ([DateTime]::UtcNow -lt $deadline) {
  $roots = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $processCondition)
  foreach ($candidate in $roots) {
    if ($candidate.Current.Name -in @('PromptBox QA export', 'PromptBox QA import')) { $dialog = $candidate; break }
    $dialog = $candidate.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $classCondition)
    if ($null -ne $dialog) { break }
  }
  if ($null -ne $dialog) { break }
  Start-Sleep -Milliseconds 100
}
if ($null -eq $dialog) { throw ('The isolated QA file dialog did not appear. Windows: ' + (($roots | ForEach-Object { $_.Current.Name + ':' + $_.Current.ClassName }) -join ', ')) }
$editCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Edit')
$fileEdit = $null
while ([DateTime]::UtcNow -lt $deadline -and $null -eq $fileEdit) {
  $edits = $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCondition)
  foreach ($edit in $edits) {
    if ($edit.Current.AutomationId -in @('1001','1148') -or $edit.Current.Name -match 'File name') { $fileEdit = $edit; break }
  }
  if ($null -eq $fileEdit) { Start-Sleep -Milliseconds 100 }
}
if ($null -eq $fileEdit) {
  $dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { @{ Name=$_.Current.Name; Id=$_.Current.AutomationId; Type=$_.Current.ControlType.ProgrammaticName; Class=$_.Current.ClassName; Handle=$_.Current.NativeWindowHandle } } | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot '..\qa-artifacts\dialog-tree.json')
  throw 'File name control not found; see qa-artifacts/dialog-tree.json.'
}
try {
  $pattern = $fileEdit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $pattern.SetValue($FilePath)
} catch { [QualityDialogControls]::SetText($fileEdit.Current.NativeWindowHandle, $FilePath) }
$buttonId = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, '1')
$buttonClass = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Button')
$buttonCondition = New-Object System.Windows.Automation.AndCondition($buttonId, $buttonClass)
$button = $dialog.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $buttonCondition)
if ($null -eq $button) { throw 'File dialog accept button not found.' }
try {
  $invoke = $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $invoke.Invoke()
} catch { [QualityDialogControls]::Click($button.Current.NativeWindowHandle) }
Write-Output 'Accepted the file path through Windows UI Automation.'
