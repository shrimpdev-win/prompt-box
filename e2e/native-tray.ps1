param(
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$QualityProcessId,
  [ValidateSet('inspect','click')][string]$Action='click'
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$expectedTooltip="PromptBox QA tray PID $QualityProcessId"
# A missing/finished QA process must never fall back to another run's tray icon.
$qualityProcess=Get-Process -Id $QualityProcessId -ErrorAction Stop
if($qualityProcess.HasExited) { throw 'The requested QA process has exited.' }
Write-Output ('Looking for the exact QA tooltip: ' + $expectedTooltip)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;
public static class QualityTray {
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls,string title);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e);
  delegate bool EnumProc(IntPtr hwnd,IntPtr arg);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback,IntPtr arg);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint process);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder text,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int count);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd,uint msg,IntPtr w, StringBuilder text,uint flags,uint timeout,out IntPtr result);
  public static void DpiAware() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static void Click(int x,int y) {
    Point old; GetCursorPos(out old);
    try {
      SetCursorPos(x,y); mouse_event(2,0,0,0,UIntPtr.Zero);
      System.Threading.Thread.Sleep(40);
      mouse_event(4,0,0,0,UIntPtr.Zero);
      System.Threading.Thread.Sleep(100);
    } finally { SetCursorPos(old.X,old.Y); }
  }
  static string Tooltip(uint process) {
    string found=null;
    EnumWindows((hwnd,arg)=>{
      uint owner; GetWindowThreadProcessId(hwnd,out owner);
      if(owner!=process || !IsWindowVisible(hwnd)) return true;
      var cls=new StringBuilder(80); GetClassName(hwnd,cls,80);
      if(!cls.ToString().Equals("tooltips_class32",StringComparison.OrdinalIgnoreCase)) return true;
      var text=new StringBuilder(512); IntPtr result;
      if(SendMessageTimeout(hwnd,13,new IntPtr(512),text,2,100,out result)==IntPtr.Zero) return true;
      found=text.ToString(); return false;
    },IntPtr.Zero);
    return found;
  }
  static bool CursorAt(int x,int y) { Point point; return GetCursorPos(out point) && point.X==x && point.Y==y; }
  public static bool FindByTooltip(IntPtr overflow,int[] points,int parkX,int parkY,string expectedTooltip,bool click) {
    uint process; GetWindowThreadProcessId(overflow,out process);
    if(process==0) return false;
    Point old; GetCursorPos(out old); Point owned=old;
    var timer=Stopwatch.StartNew(); int checkedPoints=0;
    try {
      for(int i=0;i+1<points.Length && timer.ElapsedMilliseconds<45000;i+=2) {
        // Clear the previous hover first. A tooltip left over from another cell must never authorize a click.
        SetCursorPos(parkX,parkY); owned.X=parkX; owned.Y=parkY;
        int clearSamples=0; long clearUntil=timer.ElapsedMilliseconds+400;
        while(timer.ElapsedMilliseconds<clearUntil && clearSamples<2) {
          System.Threading.Thread.Sleep(40);
          if(!CursorAt(parkX,parkY)) return false;
          clearSamples=Tooltip(process)==null ? clearSamples+1 : 0;
        }
        if(clearSamples<2) continue;
        int x=points[i],y=points[i+1]; SetCursorPos(x,y); owned.X=x; owned.Y=y; checkedPoints++;
        long hoverUntil=Math.Min(45000,timer.ElapsedMilliseconds+800);
        while(timer.ElapsedMilliseconds<hoverUntil) {
          System.Threading.Thread.Sleep(40);
          if(!CursorAt(x,y) || !IsWindowVisible(overflow)) return false;
          string text=Tooltip(process);
          if(text==null) continue;
          if(text!=expectedTooltip) {
            if(text.StartsWith("PromptBox QA tray",StringComparison.Ordinal)) Console.WriteLine("Skipped another QA tooltip at "+x+","+y+": "+text);
            break;
          }
          // Require the exact new tooltip to remain stable at this cell, with no user pointer movement.
          System.Threading.Thread.Sleep(100);
          if(!CursorAt(x,y) || Tooltip(process)!=expectedTooltip) break;
          Console.WriteLine("Verified exact tooltip: "+expectedTooltip+" at "+x+","+y+".");
          if(click) Click(x,y);
          return true;
        }
      }
    } finally {
      Console.WriteLine("Tooltip search: "+checkedPoints+" of "+(points.Length/2)+" candidates in "+timer.ElapsedMilliseconds+" ms.");
      if(CursorAt(owned.X,owned.Y)) SetCursorPos(old.X,old.Y);
    }
    return false;
  }
}
'@
[QualityTray]::DpiAware()
function FindTrayIcon {
  foreach($class in @('Shell_TrayWnd','NotifyIconOverflowWindow','TopLevelWindowForOverflowXamlIsland')) {
    $handle=[QualityTray]::FindWindow($class,$null)
    if($handle -eq [IntPtr]::Zero) { continue }
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($handle)
    $condition=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$expectedTooltip)
    $found=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$condition)
    if($null -ne $found -and !$found.Current.IsOffscreen) { return $found }
  }
  return $null
}
$icon=FindTrayIcon
if($null -eq $icon) {
  $tray=[System.Windows.Automation.AutomationElement]::FromHandle([QualityTray]::FindWindow('Shell_TrayWnd',$null))
  $all=$tray.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $chevron=$all | Where-Object { $_.Current.AutomationId -match 'Chevron|Overflow|^1502$' } | Select-Object -First 1
  if($null -eq $chevron) {
    $all | ForEach-Object { @{Name=$_.Current.Name;Id=$_.Current.AutomationId;Class=$_.Current.ClassName} } | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot '..\qa-artifacts\tray-tree.json')
    throw 'QA tray icon is not exposed; inspect qa-artifacts/tray-tree.json.'
  }
  $rect=$chevron.Current.BoundingRectangle
  [QualityTray]::Click([int]($rect.X+$rect.Width/2),[int]($rect.Y+$rect.Height/2))
  Start-Sleep -Milliseconds 500
  $icon=FindTrayIcon
}
if($null -eq $icon) {
  foreach($class in @('NotifyIconOverflowWindow','TopLevelWindowForOverflowXamlIsland')) {
    $overflow=[QualityTray]::FindWindow($class,$null)
    if($overflow -eq [IntPtr]::Zero) { continue }
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($overflow)
    $bounds=$root.Current.BoundingRectangle
    if($bounds.Width -le 0 -or $bounds.Height -le 0 -or $root.Current.IsOffscreen) { continue }
    Write-Output ('Overflow bounds: ' + $bounds.ToString())
    $scale=[Math]::Max(1,[QualityTray]::GetDpiForWindow($overflow)/96.0)
    $points=New-Object 'System.Collections.Generic.List[int]'
    $seen=New-Object 'System.Collections.Generic.HashSet[string]'
    # UIA can expose the actual icon/button rectangles even when the tooltip names are missing.
    $cells=@($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object {
      $rect=$_.Current.BoundingRectangle
      if(!$_.Current.IsOffscreen -and $rect.Width -ge 8 -and $rect.Height -ge 8 -and $rect.Width -le 80*$scale -and $rect.Height -le 80*$scale -and $bounds.Contains($rect)) {
        [PSCustomObject]@{X=[int]($rect.X+$rect.Width/2);Y=[int]($rect.Y+$rect.Height/2)}
      }
    })
    foreach($cell in ($cells | Sort-Object -Property @{Expression='Y';Descending=$true},@{Expression='X';Descending=$true})) {
      if($seen.Add("$($cell.X),$($cell.Y)")) { $points.Add($cell.X); $points.Add($cell.Y) }
    }
    Write-Output ('UIA icon candidates: ' + ($points.Count/2))
    # Use a coarse logical-pixel probe grid. Physical 24px sampling at high DPI repeats
    # the same icon many times (the reported 560x480 popup previously needed over four minutes).
    # Keep a bounded geometric fallback for shells that omit their icon children from UIA.
    $step=[Math]::Max(24,[int](32*$scale))
    for($y=[int]($bounds.Bottom-$step/2);$y -ge $bounds.Top;$y-=$step) {
      for($x=[int]($bounds.Right-$step/2);$x -ge $bounds.Left;$x-=$step) {
        if($seen.Add("$x,$y")) { $points.Add($x); $points.Add($y) }
      }
    }
    # An overflow border/padding can offset the cells. Probe from the opposite padded origin too.
    for($y=[int]($bounds.Top+8*$scale+$step/2);$y -lt $bounds.Bottom;$y+=$step) {
      for($x=[int]($bounds.Left+8*$scale+$step/2);$x -lt $bounds.Right;$x+=$step) {
        if($seen.Add("$x,$y")) { $points.Add($x); $points.Add($y) }
      }
    }
    if([QualityTray]::FindByTooltip($overflow,$points.ToArray(),[int]($bounds.Left-16),[int]($bounds.Top-16),$expectedTooltip,$Action -eq 'click')) {
      if($Action -eq 'click') { Write-Output 'Clicked the QA icon after verifying its fresh tooltip.' }
      else { Write-Output 'Found the QA icon by its fresh tooltip without clicking.' }
      exit 0
    }
    break # The helper must remain inside its caller's 60-second deadline.
  }
  throw 'QA tray icon not found within the bounded overflow tooltip search.'
}
if($Action -eq 'click') {
  $rect=$icon.Current.BoundingRectangle
  if($rect.Width -le 0 -or $rect.Height -le 0) { throw 'QA tray icon is not visible.' }
  [QualityTray]::Click([int]($rect.X+$rect.Width/2),[int]($rect.Y+$rect.Height/2))
}
Write-Output ('Found the isolated QA tray icon by its exact UIA name: ' + $expectedTooltip)
